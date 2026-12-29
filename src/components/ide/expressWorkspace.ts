// Rigorous multi-file Express-alike web framework ("@express/*") + PulseBoard REST API server demo.
// Kept in its own module so workspaceStore.ts stays concise and maintainable.

const TYPELANG_JSONC = `// Multi-file Express-alike Web Framework & REST API Demo (PulseBoard)
// Architecture:
//   packages/express/*  — Reusable Express-style framework (Router, Middleware, Error Chain, JSON Parser)
//   src/store.tl        — Thread-safe Mutex/Atomic in-memory database + JSON serializers
//   src/routes/*        — Modular mounted sub-routers (/health, /api/v1/projects, /api/v1/tasks)
//   src/main.tl         — Server bootstrap + 16-scenario concurrent integration test suite
{
  "name": "express-rest-api",
  "version": "1.0.0",
  "entry": "src/main.tl",
  "paths": {
    "@/*": "src/*",
    "@express/*": "packages/express/*"
  },
  "dependencies": {}
}
`;

const EXPRESS_TYPES_TL = `// @express/types — Core types for the TypeLang Express-alike framework
import HTTP
import Map
import Sync

export type Request = {
  method: string,
  path: string,
  originalUrl: string,
  queryString: string,
  query: Map,
  headers: Map,
  params: Map,
  body: string,
  locals: Map,
  mut requestId: string
}

export type Response = {
  mut statusCode: number,
  mut body: string,
  mut contentType: string,
  mut sent: boolean,
  mut hasError: boolean,
  mut errorStatus: number,
  mut errorMessage: string,
  headers: Map,
  locals: Map
}

export type NextFn = () => void
export type Handler = (req: Request, res: Response, next: NextFn) => void
export type ErrorHandler = (err: string, req: Request, res: Response, next: NextFn) => void

export type RouteEntry = {
  kind: string,
  method: string,
  pattern: string,
  mountPrefix: string,
  handler: Handler
}

export type ErrorMiddlewareEntry = {
  mountPrefix: string,
  handler: ErrorHandler
}

export type Router = {
  name: string,
  routes: Mutex<Array<RouteEntry>>,
  errorHandlers: Mutex<Array<ErrorMiddlewareEntry>>
}

export type App = {
  router: Router,
  settings: Map,
  server: Mutex<Option<HttpServer>>
}
`;

const EXPRESS_JSON_TL = `// @express/json — Safe pure-TypeLang JSON builder & strict object parser
// Avoids untyped host JSON.parse so behavior is consistent across JS, Evaluator, LLVM, and Native targets.
import String
import Array
import Map

export function escapeJson(s: string): string {
  let step1 = String.replaceAll(s, "\\\\", "\\\\\\\\")
  let step2 = String.replaceAll(step1, "\\"", "\\\\\\"")
  let step3 = String.replaceAll(step2, "\\n", "\\\\n")
  let step4 = String.replaceAll(step3, "\\r", "\\\\r")
  String.replaceAll(step4, "\\t", "\\\\t")
}

export function jStr(s: string): string {
  String.concat("\\"", String.concat(escapeJson(s), "\\""))
}

export function jNum(n: number): string {
  to_string(n)
}

export function jBool(b: boolean): string {
  if (b) { "true" } else { "false" }
}

export function jNull(): string {
  "null"
}

export function jField(key: string, rawJsonValue: string): string {
  String.concat(jStr(key), String.concat(":", rawJsonValue))
}

export function jObj(fields: Array<string>): string {
  String.concat("{", String.concat(Array.join(fields, ","), "}"))
}

export function jArr(items: Array<string>): string {
  String.concat("[", String.concat(Array.join(items, ","), "]"))
}

export function jError(statusCode: number, message: string, requestId: string): string {
  jObj([
    jField("error", jStr(message)),
    jField("status", jNum(statusCode)),
    jField("requestId", jStr(requestId))
  ])
}

// ---------- Strict Pure-TypeLang JSON Flat-Object Parser ----------

function isWs(code: number): boolean {
  code == 32 || code == 9 || code == 10 || code == 13
}

function isDigit(code: number): boolean {
  code >= 48 && code <= 57
}

function skipWs(src: string, start: number): number {
  let len = String.len(src)
  let mut i = start
  while (i < len && isWs(String.charCodeAt(src, i))) {
    i = i + 1
  }
  i
}

type ParseStep = {
  ok: boolean,
  value: string,
  nextIdx: number,
  error: string
}

function stepOk(value: string, nextIdx: number): ParseStep {
  { ok: true, value: value, nextIdx: nextIdx, error: "" }
}

function stepErr(error: string, idx: number): ParseStep {
  { ok: false, value: "", nextIdx: idx, error: error }
}

function parseJsonStringAt(src: string, start: number): ParseStep {
  let len = String.len(src)
  if (start >= len || String.charCodeAt(src, start) != 34) {
    stepErr("Expected double-quote to start JSON string", start)
  } else {
    let mut i = start + 1
    let mut out = ""
    let mut closed = false
    let mut failed = false
    let mut errMsg = ""
    while (i < len && !closed && !failed) {
      let c = String.charCodeAt(src, i)
      if (c == 34) {
        closed = true
        i = i + 1
      } else if (c == 92) {
        i = i + 1
        if (i >= len) {
          failed = true
          errMsg = "Unterminated escape sequence in JSON string"
        } else {
          let esc = String.charCodeAt(src, i)
          if (esc == 34) {
            out = String.concat(out, "\\"")
          } else if (esc == 92) {
            out = String.concat(out, "\\\\")
          } else if (esc == 47) {
            out = String.concat(out, "/")
          } else if (esc == 110) {
            out = String.concat(out, "\\n")
          } else if (esc == 114) {
            out = String.concat(out, "\\r")
          } else if (esc == 116) {
            out = String.concat(out, "\\t")
          } else {
            failed = true
            errMsg = String.concat("Unsupported escape sequence at position ", to_string(i))
          }
          i = i + 1
        }
      } else {
        out = String.concat(out, String.slice(src, i, i + 1))
        i = i + 1
      }
    }
    if (failed) {
      stepErr(errMsg, i)
    } else if (!closed) {
      stepErr("Unterminated JSON string literal", i)
    } else {
      stepOk(out, i)
    }
  }
}

function parseJsonValueAsString(src: string, start: number): ParseStep {
  let len = String.len(src)
  let i = skipWs(src, start)
  if (i >= len) {
    stepErr("Unexpected end of JSON input while reading value", i)
  } else {
    let c = String.charCodeAt(src, i)
    if (c == 34) {
      parseJsonStringAt(src, i)
    } else if (c == 45 || isDigit(c)) {
      let mut j = i
      if (c == 45) { j = j + 1 }
      let digitStart = j
      while (j < len && isDigit(String.charCodeAt(src, j))) { j = j + 1 }
      if (j == digitStart) {
        stepErr("Invalid JSON number", i)
      } else {
        if (j < len && String.charCodeAt(src, j) == 46) {
          j = j + 1
          while (j < len && isDigit(String.charCodeAt(src, j))) { j = j + 1 }
        }
        stepOk(String.slice(src, i, j), j)
      }
    } else if (String.startsWith(String.slice(src, i, len), "true")) {
      stepOk("true", i + 4)
    } else if (String.startsWith(String.slice(src, i, len), "false")) {
      stepOk("false", i + 5)
    } else if (String.startsWith(String.slice(src, i, len), "null")) {
      stepOk("", i + 4)
    } else {
      stepErr(String.concat("Unexpected JSON token at position ", to_string(i)), i)
    }
  }
}

export function parseJsonObject(src: string): Result<Map, string> {
  let result = Map.new()
  let len = String.len(src)
  let mut i = skipWs(src, 0)
  if (i >= len || String.charCodeAt(src, i) != 123) {
    Err("JSON body must be an object starting with '{'")
  } else {
    i = skipWs(src, i + 1)
    if (i < len && String.charCodeAt(src, i) == 125) {
      let tail = skipWs(src, i + 1)
      if (tail != len) {
        Err("Unexpected trailing characters after JSON object")
      } else {
        Ok(result)
      }
    } else {
      let mut done = false
      let mut errMsg = ""
      while (!done && String.len(errMsg) == 0) {
        let keyStep = parseJsonStringAt(src, i)
        if (!keyStep.ok) {
          errMsg = keyStep.error
        } else {
          i = skipWs(src, keyStep.nextIdx)
          if (i >= len || String.charCodeAt(src, i) != 58) {
            errMsg = String.concat("Expected ':' after key '", String.concat(keyStep.value, "'"))
          } else {
            let valStep = parseJsonValueAsString(src, i + 1)
            if (!valStep.ok) {
              errMsg = valStep.error
            } else {
              let _put = Map.set(result, keyStep.value, valStep.value)
              i = skipWs(src, valStep.nextIdx)
              if (i >= len) {
                errMsg = "Unterminated JSON object (missing '}')"
              } else {
                let sep = String.charCodeAt(src, i)
                if (sep == 44) {
                  i = skipWs(src, i + 1)
                } else if (sep == 125) {
                  let tail = skipWs(src, i + 1)
                  if (tail != len) {
                    errMsg = "Unexpected trailing characters after JSON object"
                  } else {
                    done = true
                  }
                } else {
                  errMsg = String.concat("Expected ',' or '}' at position ", to_string(i))
                }
              }
            }
          }
        }
      }
      if (String.len(errMsg) > 0) {
        Err(errMsg)
      } else {
        Ok(result)
      }
    }
  }
}
`;

const EXPRESS_QUERY_TL = `// @express/query — Query string, header, and typed route-parameter helpers
import HTTP
import String
import Array
import Map
import { Request } from "@express/types"

export function parseQueryString(raw: string): Map {
  let out = Map.new()
  let trimmed = if (String.startsWith(raw, "?")) { String.slice(raw, 1, String.len(raw)) } else { raw }
  if (String.len(trimmed) == 0) {
    out
  } else {
    let parts = String.split(trimmed, "&")
    let mut i = 0
    while (i < Array.len(parts)) {
      let part = parts[i]
      if (String.len(part) > 0) {
        let eqIdx = String.indexOf(part, "=")
        if (eqIdx >= 0) {
          let key = HTTP.urlDecode(String.slice(part, 0, eqIdx))
          let val = HTTP.urlDecode(String.slice(part, eqIdx + 1, String.len(part)))
          let _set = Map.set(out, key, val)
        } else {
          let _set = Map.set(out, HTTP.urlDecode(part), "true")
        }
      }
      i = i + 1
    }
    out
  }
}

export function normalizeHeaders(raw: Map): Map {
  let out = Map.new()
  let ks = Map.keys(raw)
  let mut i = 0
  while (i < Array.len(ks)) {
    let k = ks[i]
    let v = Map.get(raw, k)
    let _set = Map.set(out, String.toLowerCase(k), v)
    i = i + 1
  }
  out
}

export function queryParam(req: Request, key: string, fallback: string): string {
  if (Map.has(req.query, key)) { Map.get(req.query, key) } else { fallback }
}

export function queryInt(req: Request, key: string, fallback: number): number {
  if (!Map.has(req.query, key)) {
    fallback
  } else {
    let raw = String.trim(Map.get(req.query, key))
    match (parseStrictPositiveInt(raw)) {
      Some(n) => n
      None => fallback
    }
  }
}

export function header(req: Request, name: string, fallback: string): string {
  let lower = String.toLowerCase(name)
  if (Map.has(req.headers, lower)) { Map.get(req.headers, lower) } else { fallback }
}

export function pathParam(req: Request, name: string, fallback: string): string {
  if (Map.has(req.params, name)) { Map.get(req.params, name) } else { fallback }
}

export function parseStrictPositiveInt(raw: string): Option<number> {
  let s = String.trim(raw)
  let len = String.len(s)
  if (len == 0) {
    None
  } else {
    let mut i = 0
    let mut ok = true
    while (i < len) {
      let c = String.charCodeAt(s, i)
      if (c < 48 || c > 57) {
        ok = false
      }
      i = i + 1
    }
    if (!ok) {
      None
    } else {
      let n = String.parseInt(s)
      if (n <= 0) { None } else { Some(n) }
    }
  }
}

export function pathId(req: Request, name: string): Option<number> {
  if (!Map.has(req.params, name)) {
    None
  } else {
    parseStrictPositiveInt(Map.get(req.params, name))
  }
}
`;

const EXPRESS_RESPONSE_TL = `// @express/response — Express-style mutable Response builder & error trigger helpers
import Map
import { Response } from "@express/types"

export function createResponse(): Response {
  {
    statusCode: 200,
    body: "",
    contentType: "text/plain; charset=utf-8",
    sent: false,
    hasError: false,
    errorStatus: 500,
    errorMessage: "",
    headers: Map.new(),
    locals: Map.new()
  }
}

export function status(res: Response, code: number): Response {
  res.statusCode = code
  res
}

export function setHeader(res: Response, key: string, value: string): Response {
  let _set = Map.set(res.headers, key, value)
  res
}

export function send(res: Response, body: string): void {
  if (!res.sent) {
    res.body = body
    res.sent = true
  }
}

export function text(res: Response, body: string): void {
  res.contentType = "text/plain; charset=utf-8"
  send(res, body)
}

export function html(res: Response, body: string): void {
  res.contentType = "text/html; charset=utf-8"
  send(res, body)
}

export function json(res: Response, body: string): void {
  res.contentType = "application/json; charset=utf-8"
  send(res, body)
}

export function noContent(res: Response): void {
  res.statusCode = 204
  res.contentType = "text/plain; charset=utf-8"
  send(res, "")
}

export function redirect(res: Response, location: string, code: number): void {
  res.statusCode = code
  let _h = setHeader(res, "Location", location)
  text(res, "")
}

export function fail(res: Response, statusCode: number, message: string): void {
  res.hasError = true
  res.errorStatus = statusCode
  res.errorMessage = message
}
`;

const EXPRESS_ROUTER_TL = `// @express/router — Express-alike Router with :params, wildcards, nested mounting, next(), and error chain
import HTTP
import String
import Array
import Map
import Sync
import { Request, Response, Handler, ErrorHandler, RouteEntry, ErrorMiddlewareEntry, Router } from "@express/types"
import { json, fail } from "@express/response"
import { jError } from "@express/json"

export function normalizePath(p: string): string {
  let trimmed = String.trim(p)
  if (String.len(trimmed) == 0) {
    "/"
  } else {
    let withSlash = if (String.startsWith(trimmed, "/")) { trimmed } else { String.concat("/", trimmed) }
    if (String.len(withSlash) > 1 && String.endsWith(withSlash, "/")) {
      String.slice(withSlash, 0, String.len(withSlash) - 1)
    } else {
      withSlash
    }
  }
}

export function joinPaths(prefix: string, sub: string): string {
  let p = normalizePath(prefix)
  let s = normalizePath(sub)
  if (p == "/") {
    s
  } else if (s == "/") {
    p
  } else {
    String.concat(p, s)
  }
}

export function matchPrefix(prefix: string, reqPath: string): boolean {
  let p = normalizePath(prefix)
  let r = normalizePath(reqPath)
  if (p == "/") {
    true
  } else {
    r == p || String.startsWith(r, String.concat(p, "/"))
  }
}

export function matchPathPattern(pattern: string, reqPath: string): Option<Map> {
  let normPat = normalizePath(pattern)
  let normReq = normalizePath(reqPath)
  if (normPat == "*" || normPat == "/*") {
    Some(Map.new())
  } else {
    let patSegs = if (normPat == "/") { [] } else { String.split(String.slice(normPat, 1, String.len(normPat)), "/") }
    let reqSegs = if (normReq == "/") { [] } else { String.split(String.slice(normReq, 1, String.len(normReq)), "/") }
    let patLen = Array.len(patSegs)
    let reqLen = Array.len(reqSegs)
    let params = Map.new()
    let mut i = 0
    let mut matched = true
    let mut wildcardHit = false
    while (i < patLen && matched && !wildcardHit) {
      let seg = patSegs[i]
      if (seg == "*") {
        wildcardHit = true
        let rest = Array.slice(reqSegs, i, reqLen)
        let _w = Map.set(params, "*", Array.join(rest, "/"))
      } else if (i >= reqLen) {
        matched = false
      } else if (String.startsWith(seg, ":")) {
        let paramName = String.slice(seg, 1, String.len(seg))
        let _p = Map.set(params, paramName, HTTP.urlDecode(reqSegs[i]))
      } else if (seg != reqSegs[i]) {
        matched = false
      }
      i = i + 1
    }
    if (matched && (wildcardHit || patLen == reqLen)) {
      Some(params)
    } else {
      None
    }
  }
}

export function createRouter(name: string): Router {
  let emptyRoutes: Array<RouteEntry> = []
  let emptyErrs: Array<ErrorMiddlewareEntry> = []
  {
    name: name,
    routes: Sync.newMutex(emptyRoutes),
    errorHandlers: Sync.newMutex(emptyErrs)
  }
}

function addEntry(router: Router, entry: RouteEntry): void {
  let _u = Sync.update(router.routes, (list: Array<RouteEntry>) => Array.push(list, entry))
}

export function use(router: Router, handler: Handler): void {
  addEntry(router, { kind: "middleware", method: "ALL", pattern: "*", mountPrefix: "/", handler: handler })
}

export function useAt(router: Router, prefix: string, handler: Handler): void {
  addEntry(router, { kind: "middleware", method: "ALL", pattern: "*", mountPrefix: normalizePath(prefix), handler: handler })
}

export function useError(router: Router, handler: ErrorHandler): void {
  let entry: ErrorMiddlewareEntry = { mountPrefix: "/", handler: handler }
  let _u = Sync.update(router.errorHandlers, (list: Array<ErrorMiddlewareEntry>) => Array.push(list, entry))
}

export function get(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "GET", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

export function post(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "POST", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

export function put(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "PUT", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

export function patch(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "PATCH", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

export function del(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "DELETE", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

export function all(router: Router, pattern: string, handler: Handler): void {
  addEntry(router, { kind: "route", method: "ALL", pattern: normalizePath(pattern), mountPrefix: "/", handler: handler })
}

// Flattens child router entries into parent router under the given prefix (Express app.use('/prefix', router))
export function mount(parent: Router, prefix: string, child: Router): void {
  let cleanPrefix = normalizePath(prefix)
  let childRoutes = Sync.get(child.routes)
  let mut i = 0
  while (i < Array.len(childRoutes)) {
    let r = childRoutes[i]
    if (r.kind == "middleware") {
      addEntry(parent, {
        kind: "middleware",
        method: r.method,
        pattern: r.pattern,
        mountPrefix: joinPaths(cleanPrefix, r.mountPrefix),
        handler: r.handler
      })
    } else {
      addEntry(parent, {
        kind: "route",
        method: r.method,
        pattern: joinPaths(cleanPrefix, r.pattern),
        mountPrefix: cleanPrefix,
        handler: r.handler
      })
    }
    i = i + 1
  }
  let childErrs = Sync.get(child.errorHandlers)
  let mut j = 0
  while (j < Array.len(childErrs)) {
    let e = childErrs[j]
    let merged: ErrorMiddlewareEntry = { mountPrefix: joinPaths(cleanPrefix, e.mountPrefix), handler: e.handler }
    let _u = Sync.update(parent.errorHandlers, (list: Array<ErrorMiddlewareEntry>) => Array.push(list, merged))
    j = j + 1
  }
}

function copyParams(target: Map, source: Map): void {
  let ks = Map.keys(source)
  let mut i = 0
  while (i < Array.len(ks)) {
    let k = ks[i]
    let _set = Map.set(target, k, Map.get(source, k))
    i = i + 1
  }
}

function dispatchErrors(
  errs: Array<ErrorMiddlewareEntry>,
  idx: number,
  req: Request,
  res: Response
): void {
  if (res.sent) {
    ()
  } else if (idx >= Array.len(errs)) {
    res.statusCode = res.errorStatus
    json(res, jError(res.errorStatus, res.errorMessage, req.requestId))
  } else {
    let entry = errs[idx]
    if (!matchPrefix(entry.mountPrefix, req.path)) {
      dispatchErrors(errs, idx + 1, req, res)
    } else {
      let mut nextCalled = false
      let nextFn = () => {
        if (!nextCalled) {
          nextCalled = true
          dispatchErrors(errs, idx + 1, req, res)
        }
      }
      entry.handler(res.errorMessage, req, res, nextFn)
    }
  }
}

function dispatchRoutes(
  routes: Array<RouteEntry>,
  errs: Array<ErrorMiddlewareEntry>,
  idx: number,
  req: Request,
  res: Response
): void {
  if (res.hasError) {
    dispatchErrors(errs, 0, req, res)
  } else if (res.sent) {
    ()
  } else if (idx >= Array.len(routes)) {
    res.statusCode = 404
    json(res, jError(404, String.concat("Cannot ", String.concat(req.method, String.concat(" ", req.path))), req.requestId))
  } else {
    let entry = routes[idx]
    let mut shouldRun = false
    if (entry.kind == "middleware") {
      shouldRun = matchPrefix(entry.mountPrefix, req.path)
    } else if (entry.method == "ALL" || entry.method == req.method) {
      match (matchPathPattern(entry.pattern, req.path)) {
        Some(extracted) => {
          copyParams(req.params, extracted)
          shouldRun = true
        }
        None => { shouldRun = false }
      }
    }
    if (!shouldRun) {
      dispatchRoutes(routes, errs, idx + 1, req, res)
    } else {
      let mut nextCalled = false
      let nextFn = () => {
        if (!nextCalled) {
          nextCalled = true
          dispatchRoutes(routes, errs, idx + 1, req, res)
        }
      }
      entry.handler(req, res, nextFn)
      if (res.hasError && !res.sent && !nextCalled) {
        dispatchErrors(errs, 0, req, res)
      }
    }
  }
}

export function dispatch(router: Router, req: Request, res: Response): void {
  let routes = Sync.get(router.routes)
  let errs = Sync.get(router.errorHandlers)
  dispatchRoutes(routes, errs, 0, req, res)
}
`;

const EXPRESS_MIDDLEWARE_TL = `// @express/middleware — Reusable Express-style middleware suite
import String
import Map
import Sync
import Channel
import { Request, Response, NextFn, Handler, ErrorHandler } from "@express/types"
import { header } from "@express/query"
import { status, setHeader, json, noContent, fail } from "@express/response"
import { parseJsonObject, jError } from "@express/json"

export function requestId(counter: Atomic): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let n = Sync.add(counter, 1)
    let id = String.concat("req-", String.padStart(to_string(n), 4, "0"))
    req.requestId = id
    let _l = Map.set(req.locals, "requestId", id)
    let _h = setHeader(res, "X-Request-Id", id)
    next()
  }
}

export function securityHeaders(): Handler {
  (_req: Request, res: Response, next: NextFn) => {
    let _h1 = setHeader(res, "X-Content-Type-Options", "nosniff")
    let _h2 = setHeader(res, "X-Frame-Options", "DENY")
    let _h3 = setHeader(res, "X-Powered-By", "TypeLang-Express/1.0")
    next()
  }
}

export function logger(logCh: Channel<string>): Handler {
  (req: Request, res: Response, next: NextFn) => {
    next()
    let rid = if (Map.has(req.locals, "requestId")) { Map.get(req.locals, "requestId") } else { req.requestId }
    let line = String.concat(
      "[",
      String.concat(
        rid,
        String.concat(
          "] ",
          String.concat(
            req.method,
            String.concat(" ", String.concat(req.path, String.concat(" -> ", to_string(res.statusCode))))
          )
        )
      )
    )
    let _sent = Channel.send(logCh, line)
  }
}

export function cors(allowedOrigin: string): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let _h1 = setHeader(res, "Access-Control-Allow-Origin", allowedOrigin)
    let _h2 = setHeader(res, "Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
    let _h3 = setHeader(res, "Access-Control-Allow-Headers", "Content-Type,Authorization")
    if (req.method == "OPTIONS") {
      noContent(res)
    } else {
      next()
    }
  }
}

export function jsonBodyParser(): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let needsBody = req.method == "POST" || req.method == "PUT" || req.method == "PATCH"
    let ctype = String.toLowerCase(header(req, "content-type", ""))
    let isJson = String.contains(ctype, "application/json")
    if (!needsBody || (!isJson && String.len(String.trim(req.body)) == 0)) {
      let _empty = Map.set(req.locals, "jsonBody", Map.new())
      next()
    } else if (String.len(String.trim(req.body)) == 0) {
      let _empty = Map.set(req.locals, "jsonBody", Map.new())
      next()
    } else {
      match (parseJsonObject(req.body)) {
        Ok(parsed) => {
          let _set = Map.set(req.locals, "jsonBody", parsed)
          next()
        }
        Err(msg) => {
          fail(res, 400, String.concat("Invalid JSON body: ", msg))
        }
      }
    }
  }
}

export function requireAuth(tokensToUsers: Map, tokensToRoles: Map): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let auth = header(req, "authorization", "")
    if (!String.startsWith(auth, "Bearer ")) {
      let _s = status(res, 401)
      json(res, jError(401, "Missing or invalid Bearer Authorization header", req.requestId))
    } else {
      let token = String.trim(String.slice(auth, 7, String.len(auth)))
      if (!Map.has(tokensToUsers, token)) {
        let _s = status(res, 401)
        json(res, jError(401, "Unknown or expired API token", req.requestId))
      } else {
        let _u = Map.set(req.locals, "user", Map.get(tokensToUsers, token))
        let role = if (Map.has(tokensToRoles, token)) { Map.get(tokensToRoles, token) } else { "viewer" }
        let _r = Map.set(req.locals, "role", role)
        next()
      }
    }
  }
}

export function requireRole(expectedRole: string): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let actualRole = if (Map.has(req.locals, "role")) { Map.get(req.locals, "role") } else { "" }
    if (actualRole != expectedRole) {
      let _s = status(res, 403)
      json(res, jError(403, String.concat("Forbidden: requires role '", String.concat(expectedRole, "'")), req.requestId))
    } else {
      next()
    }
  }
}

export function rateLimiter(buckets: Mutex<Map>, maxPerClient: number): Handler {
  (req: Request, res: Response, next: NextFn) => {
    let clientKey = header(req, "x-client-id", "anonymous")
    let count = Sync.withLock(buckets, (m: Map) => {
      let prev = if (Map.has(m, clientKey)) { Map.get(m, clientKey) } else { 0 }
      let updated = prev + 1
      let _set = Map.set(m, clientKey, updated)
      updated
    })
    let remaining = if (maxPerClient - count > 0) { maxPerClient - count } else { 0 }
    let _h1 = setHeader(res, "X-RateLimit-Limit", to_string(maxPerClient))
    let _h2 = setHeader(res, "X-RateLimit-Remaining", to_string(remaining))
    if (count > maxPerClient) {
      let _s = status(res, 429)
      json(res, jError(429, "Too Many Requests: rate limit exceeded", req.requestId))
    } else {
      next()
    }
  }
}

export function errorHandler(): ErrorHandler {
  (err: string, req: Request, res: Response, _next: NextFn) => {
    let rid = if (Map.has(req.locals, "requestId")) { Map.get(req.locals, "requestId") } else { req.requestId }
    let code = if (res.errorStatus >= 400) { res.errorStatus } else { 500 }
    let _s = status(res, code)
    json(res, jError(code, err, rid))
  }
}
`;

const EXPRESS_APP_TL = `// @express/app — Express-style Application factory & HTTP.serveAsync bridge
import HTTP
import String
import Map
import Sync
import { Request, Response, Handler, ErrorHandler, Router, App } from "@express/types"
import { parseQueryString, normalizeHeaders } from "@express/query"
import { createResponse } from "@express/response"
import { createRouter, use as rUse, useAt as rUseAt, useError as rUseError, mount as rMount, get as rGet, post as rPost, put as rPut, patch as rPatch, del as rDel, all as rAll, dispatch, normalizePath } from "@express/router"

export function createApp(): App {
  let emptySrv: Option<HttpServer> = None
  {
    router: createRouter("app"),
    settings: Map.new(),
    server: Sync.newMutex(emptySrv)
  }
}

export function set(app: App, key: string, value: string): void {
  let _s = Map.set(app.settings, key, value)
}

export function getSetting(app: App, key: string, fallback: string): string {
  if (Map.has(app.settings, key)) { Map.get(app.settings, key) } else { fallback }
}

export function use(app: App, handler: Handler): void {
  rUse(app.router, handler)
}

export function useAt(app: App, prefix: string, handler: Handler): void {
  rUseAt(app.router, prefix, handler)
}

export function useError(app: App, handler: ErrorHandler): void {
  rUseError(app.router, handler)
}

export function mount(app: App, prefix: string, subRouter: Router): void {
  rMount(app.router, prefix, subRouter)
}

export function get(app: App, pattern: string, handler: Handler): void {
  rGet(app.router, pattern, handler)
}

export function post(app: App, pattern: string, handler: Handler): void {
  rPost(app.router, pattern, handler)
}

export function put(app: App, pattern: string, handler: Handler): void {
  rPut(app.router, pattern, handler)
}

export function patch(app: App, pattern: string, handler: Handler): void {
  rPatch(app.router, pattern, handler)
}

export function del(app: App, pattern: string, handler: Handler): void {
  rDel(app.router, pattern, handler)
}

export function all(app: App, pattern: string, handler: Handler): void {
  rAll(app.router, pattern, handler)
}

function buildRequest(raw: HttpRequest): Request {
  let cleanPath = normalizePath(raw.path)
  let qStr = raw.query
  let original = if (String.len(qStr) > 0) { String.concat(cleanPath, String.concat("?", qStr)) } else { cleanPath }
  let normHeaders = normalizeHeaders(raw.headers)
  let rid = if (Map.has(normHeaders, "x-request-id")) { Map.get(normHeaders, "x-request-id") } else { "req-init" }
  {
    method: String.toUpperCase(raw.method),
    path: cleanPath,
    originalUrl: original,
    queryString: qStr,
    query: parseQueryString(qStr),
    headers: normHeaders,
    params: Map.new(),
    body: raw.body,
    locals: Map.new(),
    requestId: rid
  }
}

export function handleRequest(app: App, raw: HttpRequest): HttpServerResponse {
  let req = buildRequest(raw)
  let res: Response = createResponse()
  dispatch(app.router, req, res)
  HTTP.response(res.statusCode, res.body, res.contentType)
}

export function listen(app: App, port: number): HttpServer {
  let srv = HTTP.serveAsync(port, (raw: HttpRequest) => handleRequest(app, raw))
  Sync.set(app.server, Some(srv))
  srv
}

export function addressPort(app: App): number {
  match (Sync.get(app.server)) {
    Some(srv) => HTTP.serverPort(srv)
    None => 0
  }
}

export function close(app: App): void {
  match (Sync.get(app.server)) {
    Some(srv) => {
      HTTP.stopServer(srv)
      let noneSrv: Option<HttpServer> = None
      Sync.set(app.server, noneSrv)
    }
    None => ()
  }
}
`;

const STORE_TL = `// src/store.tl — Thread-safe PulseBoard in-memory store backed by Sync.Mutex & Sync.Atomic
import String
import Array
import Sync
import { jStr, jNum, jBool, jField, jObj, jArr } from "@express/json"

export type Project = {
  id: number,
  name: string,
  owner: string,
  archived: boolean
}

export type Task = {
  id: number,
  projectId: number,
  title: string,
  status: string,
  priority: string,
  assignee: string
}

export type StoreState = {
  projects: Array<Project>,
  tasks: Array<Task>
}

export type Store = {
  state: Mutex<StoreState>,
  nextProjectId: Atomic,
  nextTaskId: Atomic
}

export function createStore(): Store {
  let seedProjects: Array<Project> = [
    { id: 1, name: "Core Compiler", owner: "alice", archived: false },
    { id: 2, name: "Cloud Runtime", owner: "bob", archived: false }
  ]
  let seedTasks: Array<Task> = [
    { id: 1, projectId: 1, title: "Stabilize module resolver", status: "todo", priority: "high", assignee: "alice" },
    { id: 2, projectId: 1, title: "Benchmark SSA VM", status: "in_progress", priority: "medium", assignee: "carol" },
    { id: 3, projectId: 2, title: "Add graceful shutdown", status: "todo", priority: "high", assignee: "bob" },
    { id: 4, projectId: 2, title: "Document pluggable vtable", status: "done", priority: "low", assignee: "alice" }
  ]
  {
    state: Sync.newMutex({ projects: seedProjects, tasks: seedTasks }),
    nextProjectId: Sync.newAtomic(2),
    nextTaskId: Sync.newAtomic(4)
  }
}

export function projectToJson(p: Project): string {
  jObj([
    jField("id", jNum(p.id)),
    jField("name", jStr(p.name)),
    jField("owner", jStr(p.owner)),
    jField("archived", jBool(p.archived))
  ])
}

export function projectsToJson(list: Array<Project>): string {
  jArr(Array.map(list, (p: Project) => projectToJson(p)))
}

export function taskToJson(t: Task): string {
  jObj([
    jField("id", jNum(t.id)),
    jField("projectId", jNum(t.projectId)),
    jField("title", jStr(t.title)),
    jField("status", jStr(t.status)),
    jField("priority", jStr(t.priority)),
    jField("assignee", jStr(t.assignee))
  ])
}

export function tasksToJson(list: Array<Task>): string {
  jArr(Array.map(list, (t: Task) => taskToJson(t)))
}

export function isValidStatus(s: string): boolean {
  s == "todo" || s == "in_progress" || s == "done"
}

export function isValidPriority(p: string): boolean {
  p == "low" || p == "medium" || p == "high"
}

export function listProjects(store: Store, ownerFilter: string): Array<Project> {
  let snap = Sync.get(store.state)
  if (String.len(ownerFilter) == 0) {
    snap.projects
  } else {
    Array.filter(snap.projects, (p: Project) => p.owner == ownerFilter)
  }
}

export function getProject(store: Store, id: number): Option<Project> {
  let snap = Sync.get(store.state)
  let mut i = 0
  let mut found: Option<Project> = None
  while (i < Array.len(snap.projects)) {
    let p = snap.projects[i]
    if (p.id == id) { found = Some(p) }
    i = i + 1
  }
  found
}

export function createProject(store: Store, name: string, owner: string): Project {
  let id = Sync.add(store.nextProjectId, 1)
  let proj: Project = { id: id, name: name, owner: owner, archived: false }
  let _u = Sync.update(store.state, (s: StoreState) => {
    { projects: Array.push(s.projects, proj), tasks: s.tasks }
  })
  proj
}

export function listTasks(
  store: Store,
  projectIdFilter: number,
  statusFilter: string,
  priorityFilter: string,
  searchQuery: string
): Array<Task> {
  let snap = Sync.get(store.state)
  let qLower = String.toLowerCase(searchQuery)
  Array.filter(snap.tasks, (t: Task) => {
    let okProj = projectIdFilter <= 0 || t.projectId == projectIdFilter
    let okStatus = String.len(statusFilter) == 0 || t.status == statusFilter
    let okPrio = String.len(priorityFilter) == 0 || t.priority == priorityFilter
    let okQ = String.len(qLower) == 0 || String.contains(String.toLowerCase(t.title), qLower)
    okProj && okStatus && okPrio && okQ
  })
}

export function getTask(store: Store, id: number): Option<Task> {
  let snap = Sync.get(store.state)
  let mut i = 0
  let mut found: Option<Task> = None
  while (i < Array.len(snap.tasks)) {
    let t = snap.tasks[i]
    if (t.id == id) { found = Some(t) }
    i = i + 1
  }
  found
}

export function createTask(store: Store, projectId: number, title: string, priority: string, assignee: string): Task {
  let id = Sync.add(store.nextTaskId, 1)
  let task: Task = {
    id: id,
    projectId: projectId,
    title: title,
    status: "todo",
    priority: priority,
    assignee: assignee
  }
  let _u = Sync.update(store.state, (s: StoreState) => {
    { projects: s.projects, tasks: Array.push(s.tasks, task) }
  })
  task
}

export function updateTask(
  store: Store,
  id: number,
  title: string,
  nextStatus: string,
  nextPriority: string,
  nextAssignee: string
): Option<Task> {
  Sync.withLock(store.state, (s: StoreState) => {
    let mut updated: Option<Task> = None
    let mut nextTasks: Array<Task> = []
    let mut i = 0
    while (i < Array.len(s.tasks)) {
      let t = s.tasks[i]
      if (t.id == id) {
        let patched: Task = {
          id: t.id,
          projectId: t.projectId,
          title: if (String.len(title) > 0) { title } else { t.title },
          status: if (String.len(nextStatus) > 0) { nextStatus } else { t.status },
          priority: if (String.len(nextPriority) > 0) { nextPriority } else { t.priority },
          assignee: if (String.len(nextAssignee) > 0) { nextAssignee } else { t.assignee }
        }
        updated = Some(patched)
        nextTasks = Array.push(nextTasks, patched)
      } else {
        nextTasks = Array.push(nextTasks, t)
      }
      i = i + 1
    }
    let _set = Sync.set(store.state, { projects: s.projects, tasks: nextTasks })
    updated
  })
}

export function deleteTask(store: Store, id: number): boolean {
  let existed = match (getTask(store, id)) {
    Some(_) => true
    None => false
  }
  if (existed) {
    let _u = Sync.update(store.state, (s: StoreState) => {
      { projects: s.projects, tasks: Array.filter(s.tasks, (t: Task) => t.id != id) }
    })
  }
  existed
}

export function statsToJson(store: Store): string {
  let snap = Sync.get(store.state)
  let totalProjects = Array.len(snap.projects)
  let totalTasks = Array.len(snap.tasks)
  let todo = Array.len(Array.filter(snap.tasks, (t: Task) => t.status == "todo"))
  let inProgress = Array.len(Array.filter(snap.tasks, (t: Task) => t.status == "in_progress"))
  let done = Array.len(Array.filter(snap.tasks, (t: Task) => t.status == "done"))
  let high = Array.len(Array.filter(snap.tasks, (t: Task) => t.priority == "high"))
  jObj([
    jField("projects", jNum(totalProjects)),
    jField("totalTasks", jNum(totalTasks)),
    jField("todo", jNum(todo)),
    jField("inProgress", jNum(inProgress)),
    jField("done", jNum(done)),
    jField("highPriority", jNum(high))
  ])
}
`;

const ROUTE_HEALTH_TL = `// src/routes/health.tl — Liveness & readiness sub-router mounted at /health
import Sync
import Thread
import { Router, Request, Response, NextFn } from "@express/types"
import { createRouter, get } from "@express/router"
import { status, json } from "@express/response"
import { jStr, jNum, jBool, jField, jObj } from "@express/json"
import { Store, statsToJson } from "@/store"

export function buildHealthRouter(store: Store, requestCounter: Atomic): Router {
  let router = createRouter("health")

  get(router, "/", (_req: Request, res: Response, _next: NextFn) => {
    let _s = status(res, 200)
    json(res, jObj([
      jField("status", jStr("ok")),
      jField("service", jStr("pulseboard-api")),
      jField("requestsServed", jNum(Sync.load(requestCounter)))
    ]))
  })

  get(router, "/ready", (_req: Request, res: Response, _next: NextFn) => {
    let _s = status(res, 200)
    json(res, jObj([
      jField("ready", jBool(true)),
      jField("cpus", jNum(Thread.cpuCount())),
      jField("counts", statsToJson(store))
    ]))
  })

  router
}
`;

const ROUTE_PROJECTS_TL = `// src/routes/projects.tl — Mounted /api/v1/projects router with RBAC & validation
import String
import Array
import Map
import { Router, Request, Response, NextFn } from "@express/types"
import { createRouter, get, post } from "@express/router"
import { status, json, fail } from "@express/response"
import { queryParam, pathId } from "@express/query"
import { requireRole } from "@express/middleware"
import { jNum, jField, jObj } from "@express/json"
import {
  Store,
  listProjects,
  getProject,
  createProject,
  projectToJson,
  projectsToJson,
  listTasks,
  tasksToJson,
  createTask,
  taskToJson,
  isValidPriority
} from "@/store"

export function buildProjectsRouter(store: Store): Router {
  let router = createRouter("projects")
  let adminOnly = requireRole("admin")

  get(router, "/", (req: Request, res: Response, _next: NextFn) => {
    let owner = queryParam(req, "owner", "")
    let items = listProjects(store, owner)
    let _s = status(res, 200)
    json(res, jObj([
      jField("count", jNum(Array.len(items))),
      jField("items", projectsToJson(items))
    ]))
  })

  get(router, "/:projectId", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "projectId")) {
      None => fail(res, 400, "Invalid projectId: expected a positive integer")
      Some(pid) => {
        match (getProject(store, pid)) {
          Some(proj) => {
            let _s = status(res, 200)
            json(res, projectToJson(proj))
          }
          None => fail(res, 404, String.concat("Project not found: ", to_string(pid)))
        }
      }
    }
  })

  // Chain admin-only middleware before POST /api/v1/projects
  post(router, "/", adminOnly)
  post(router, "/", (req: Request, res: Response, _next: NextFn) => {
    let bodyMap = Map.get(req.locals, "jsonBody")
    let name = if (Map.has(bodyMap, "name")) { String.trim(Map.get(bodyMap, "name")) } else { "" }
    let owner = if (Map.has(bodyMap, "owner")) { String.trim(Map.get(bodyMap, "owner")) } else { Map.get(req.locals, "user") }
    if (String.len(name) < 2) {
      fail(res, 400, "Project 'name' must be at least 2 characters")
    } else {
      let created = createProject(store, name, owner)
      let _s = status(res, 201)
      json(res, projectToJson(created))
    }
  })

  get(router, "/:projectId/tasks", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "projectId")) {
      None => fail(res, 400, "Invalid projectId: expected a positive integer")
      Some(pid) => {
        match (getProject(store, pid)) {
          None => fail(res, 404, String.concat("Project not found: ", to_string(pid)))
          Some(_) => {
            let items = listTasks(
              store,
              pid,
              queryParam(req, "status", ""),
              queryParam(req, "priority", ""),
              queryParam(req, "q", "")
            )
            let _s = status(res, 200)
            json(res, jObj([
              jField("projectId", jNum(pid)),
              jField("count", jNum(Array.len(items))),
              jField("items", tasksToJson(items))
            ]))
          }
        }
      }
    }
  })

  post(router, "/:projectId/tasks", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "projectId")) {
      None => fail(res, 400, "Invalid projectId: expected a positive integer")
      Some(pid) => {
        match (getProject(store, pid)) {
          None => fail(res, 404, String.concat("Project not found: ", to_string(pid)))
          Some(_) => {
            let bodyMap = Map.get(req.locals, "jsonBody")
            let title = if (Map.has(bodyMap, "title")) { String.trim(Map.get(bodyMap, "title")) } else { "" }
            let priority = if (Map.has(bodyMap, "priority")) { String.trim(Map.get(bodyMap, "priority")) } else { "medium" }
            let assignee = if (Map.has(bodyMap, "assignee")) { String.trim(Map.get(bodyMap, "assignee")) } else { Map.get(req.locals, "user") }
            if (String.len(title) < 3) {
              fail(res, 400, "Task 'title' must be at least 3 characters")
            } else if (!isValidPriority(priority)) {
              fail(res, 400, "Task 'priority' must be low, medium, or high")
            } else {
              let task = createTask(store, pid, title, priority, assignee)
              let _s = status(res, 201)
              json(res, taskToJson(task))
            }
          }
        }
      }
    }
  })

  router
}
`;

const ROUTE_TASKS_TL = `// src/routes/tasks.tl — Mounted /api/v1/tasks router with filtering, pagination, PATCH, DELETE & stats
import String
import Array
import Map
import { Router, Request, Response, NextFn } from "@express/types"
import { createRouter, get, patch, del } from "@express/router"
import { status, json, fail } from "@express/response"
import { queryParam, queryInt, pathId } from "@express/query"
import { requireRole } from "@express/middleware"
import { jNum, jBool, jField, jObj } from "@express/json"
import {
  Store,
  listTasks,
  getTask,
  updateTask,
  deleteTask,
  taskToJson,
  tasksToJson,
  statsToJson,
  isValidStatus,
  isValidPriority
} from "@/store"

export function buildTasksRouter(store: Store): Router {
  let router = createRouter("tasks")
  let adminOnly = requireRole("admin")

  get(router, "/stats", (_req: Request, res: Response, _next: NextFn) => {
    let _s = status(res, 200)
    json(res, statsToJson(store))
  })

  get(router, "/", (req: Request, res: Response, _next: NextFn) => {
    let filtered = listTasks(
      store,
      0,
      queryParam(req, "status", ""),
      queryParam(req, "priority", ""),
      queryParam(req, "q", "")
    )
    let total = Array.len(filtered)
    let offset = queryInt(req, "offset", 0)
    let limit = queryInt(req, "limit", total)
    let safeOffset = if (offset < 0) { 0 } else { offset }
    let endIdx = if (safeOffset + limit > total) { total } else { safeOffset + limit }
    let page = if (safeOffset >= total) { [] } else { Array.slice(filtered, safeOffset, endIdx) }
    let _s = status(res, 200)
    json(res, jObj([
      jField("total", jNum(total)),
      jField("count", jNum(Array.len(page))),
      jField("items", tasksToJson(page))
    ]))
  })

  get(router, "/:id", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "id")) {
      None => fail(res, 400, "Invalid task id: expected a positive integer")
      Some(tid) => {
        match (getTask(store, tid)) {
          Some(task) => {
            let _s = status(res, 200)
            json(res, taskToJson(task))
          }
          None => fail(res, 404, String.concat("Task not found: ", to_string(tid)))
        }
      }
    }
  })

  patch(router, "/:id", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "id")) {
      None => fail(res, 400, "Invalid task id: expected a positive integer")
      Some(tid) => {
        let bodyMap = Map.get(req.locals, "jsonBody")
        let title = if (Map.has(bodyMap, "title")) { String.trim(Map.get(bodyMap, "title")) } else { "" }
        let nextStatus = if (Map.has(bodyMap, "status")) { String.trim(Map.get(bodyMap, "status")) } else { "" }
        let nextPriority = if (Map.has(bodyMap, "priority")) { String.trim(Map.get(bodyMap, "priority")) } else { "" }
        let nextAssignee = if (Map.has(bodyMap, "assignee")) { String.trim(Map.get(bodyMap, "assignee")) } else { "" }
        if (String.len(nextStatus) > 0 && !isValidStatus(nextStatus)) {
          fail(res, 400, "Invalid status: expected todo, in_progress, or done")
        } else if (String.len(nextPriority) > 0 && !isValidPriority(nextPriority)) {
          fail(res, 400, "Invalid priority: expected low, medium, or high")
        } else {
          match (updateTask(store, tid, title, nextStatus, nextPriority, nextAssignee)) {
            Some(updated) => {
              let _s = status(res, 200)
              json(res, taskToJson(updated))
            }
            None => fail(res, 404, String.concat("Task not found: ", to_string(tid)))
          }
        }
      }
    }
  })

  del(router, "/:id", adminOnly)
  del(router, "/:id", (req: Request, res: Response, _next: NextFn) => {
    match (pathId(req, "id")) {
      None => fail(res, 400, "Invalid task id: expected a positive integer")
      Some(tid) => {
        if (deleteTask(store, tid)) {
          let _s = status(res, 200)
          json(res, jObj([
            jField("deleted", jBool(true)),
            jField("id", jNum(tid))
          ]))
        } else {
          fail(res, 404, String.concat("Task not found: ", to_string(tid)))
        }
      }
    }
  })

  router
}
`;

const MAIN_TL = `// PulseBoard API — Rigorous Express-alike Framework Demo & 16-Scenario Integration Suite
import HTTP
import Async
import Channel
import Sync
import String
import Array
import Map
import {
  createApp,
  set,
  use,
  useAt,
  useError,
  mount,
  get,
  listen,
  addressPort,
  close
} from "@express/app"
import {
  requestId,
  securityHeaders,
  logger,
  cors,
  jsonBodyParser,
  requireAuth,
  rateLimiter,
  errorHandler
} from "@express/middleware"
import { status, json } from "@express/response"
import { jStr, jField, jObj } from "@express/json"
import { Request, Response, NextFn } from "@express/types"
import { createStore } from "@/store"
import { buildHealthRouter } from "@/routes/health"
import { buildProjectsRouter } from "@/routes/projects"
import { buildTasksRouter } from "@/routes/tasks"

println("=== PulseBoard REST API (TypeLang Express-Alike Framework) ===")

// 1. Bootstrap Express app, shared state, auth registry, and telemetry channel
let app = createApp()
set(app, "env", "production-demo")
set(app, "x-powered-by", "TypeLang-Express")

let store = createStore()
let reqCounter = Sync.newAtomic(0)
let logCh = Channel.unbounded()
let rateBuckets = Sync.newMutex(Map.new())

let tokenUsers = Map.new()
let _u1 = Map.set(tokenUsers, "adm_secret_1", "alice")
let _u2 = Map.set(tokenUsers, "usr_secret_2", "bob")
let tokenRoles = Map.new()
let _r1 = Map.set(tokenRoles, "adm_secret_1", "admin")
let _r2 = Map.set(tokenRoles, "usr_secret_2", "viewer")

// 2. Register global middleware pipeline (executes in registration order)
use(app, requestId(reqCounter))
use(app, securityHeaders())
use(app, logger(logCh))
use(app, cors("https://pulseboard.local"))
use(app, jsonBodyParser())

// 3. Public health routes (no auth required)
mount(app, "/health", buildHealthRouter(store, reqCounter))

// 4. Rate-limited public endpoint (max 2 requests per client ID)
useAt(app, "/limited", rateLimiter(rateBuckets, 2))
get(app, "/limited", (_req: Request, res: Response, _next: NextFn) => {
  let _s = status(res, 200)
  json(res, jObj([jField("ok", jStr("within-limit"))]))
})

// 5. Protected /api/v1/* middleware + mounted resource routers
useAt(app, "/api/v1", requireAuth(tokenUsers, tokenRoles))
mount(app, "/api/v1/projects", buildProjectsRouter(store))
mount(app, "/api/v1/tasks", buildTasksRouter(store))

// 6. Central Express error-handling middleware (handles fail(res, code, msg))
useError(app, errorHandler())

// 7. Start non-blocking HTTP server on ephemeral loopback port
let _srv = listen(app, 0)
let port = addressPort(app)
let baseUrl = String.concat("http://127.0.0.1:", to_string(port))
println(String.concat("Listening on ", baseUrl))

// ---------- Helpers for End-to-End Verification ----------
let mut passed = 0
let mut failed = 0

function assertEq(label: string, actualStatus: number, expectedStatus: number, body: string, mustContain: string): void {
  let okStatus = actualStatus == expectedStatus
  let okBody = String.len(mustContain) == 0 || String.contains(body, mustContain)
  if (okStatus && okBody) {
    passed = passed + 1
    println(String.concat("[PASS] ", String.concat(label, String.concat(" -> ", String.concat(to_string(actualStatus), String.concat(" ", body))))))
  } else {
    failed = failed + 1
    println(String.concat("[FAIL] ", String.concat(label, String.concat(" expected=", String.concat(to_string(expectedStatus), String.concat(" actual=", String.concat(to_string(actualStatus), String.concat(" body=", body))))))))
  }
}

function authHeaders(token: string, includeJson: boolean): Map {
  let h = Map.new()
  if (String.len(token) > 0) {
    let _a = Map.set(h, "Authorization", String.concat("Bearer ", token))
  }
  if (includeJson) {
    let _c = Map.set(h, "Content-Type", "application/json")
  }
  h
}

function req(method: string, path: string, token: string, body: string): HttpResponse {
  Async.await(HTTP.fetchWith(method, String.concat(baseUrl, path), authHeaders(token, String.len(body) > 0), body))
}

// 8. Run 16-scenario HTTP integration suite against live Express router
let r1 = req("GET", "/health", "", "")
assertEq("1. GET /health", r1.status, 200, r1.body, "\\"status\\":\\"ok\\"")

let r2 = req("GET", "/health/ready", "", "")
assertEq("2. GET /health/ready", r2.status, 200, r2.body, "\\"totalTasks\\":4")

let r3 = req("GET", "/api/v1/projects", "", "")
assertEq("3. Unauthenticated GET /projects", r3.status, 401, r3.body, "Bearer")

let r4 = req("GET", "/api/v1/projects", "usr_secret_2", "")
assertEq("4. Viewer GET /projects", r4.status, 200, r4.body, "Core Compiler")

let r5 = req("POST", "/api/v1/projects", "usr_secret_2", "{\\"name\\":\\"Blocked\\"}")
assertEq("5. Viewer POST /projects (RBAC)", r5.status, 403, r5.body, "admin")

let r6 = req("POST", "/api/v1/projects", "adm_secret_1", "{\\"name\\":\\"Edge Gateway\\",\\"owner\\":\\"alice\\"}")
assertEq("6. Admin POST /projects", r6.status, 201, r6.body, "\\"id\\":3")

let r7 = req("POST", "/api/v1/projects", "adm_secret_1", "{bad json")
assertEq("7. Malformed JSON error middleware", r7.status, 400, r7.body, "Invalid JSON body")

let r8 = req("POST", "/api/v1/projects/2/tasks", "usr_secret_2", "{\\"title\\":\\"Wire health probes\\",\\"priority\\":\\"high\\"}")
assertEq("8. POST /projects/2/tasks", r8.status, 201, r8.body, "\\"id\\":5")

let r9 = req("GET", "/api/v1/tasks?status=todo&priority=high&limit=2", "usr_secret_2", "")
assertEq("9. Filtered & paginated GET /tasks", r9.status, 200, r9.body, "\\"count\\":2")

let r10 = req("GET", "/api/v1/tasks/999", "usr_secret_2", "")
assertEq("10. Missing task 404", r10.status, 404, r10.body, "Task not found")

let r11 = req("GET", "/api/v1/tasks/not-a-number", "usr_secret_2", "")
assertEq("11. Invalid task id 400", r11.status, 400, r11.body, "positive integer")

let r12 = req("PATCH", "/api/v1/tasks/1", "usr_secret_2", "{\\"status\\":\\"done\\"}")
assertEq("12. PATCH /tasks/1 status=done", r12.status, 200, r12.body, "\\"status\\":\\"done\\"")

let r13 = req("OPTIONS", "/api/v1/tasks", "", "")
assertEq("13. CORS OPTIONS preflight", r13.status, 204, r13.body, "")

// 14. Concurrent burst via Async.all exercising Mutex/Atomic safety
let burst = Async.await(Async.all([
  HTTP.fetchWith("GET", String.concat(baseUrl, "/api/v1/tasks/stats"), authHeaders("usr_secret_2", false), ""),
  HTTP.fetchWith("GET", String.concat(baseUrl, "/api/v1/projects/1/tasks"), authHeaders("usr_secret_2", false), ""),
  HTTP.fetchWith("GET", String.concat(baseUrl, "/api/v1/tasks?q=health"), authHeaders("usr_secret_2", false), ""),
  HTTP.fetchWith("GET", String.concat(baseUrl, "/does-not-exist"), Map.new(), "")
]))
let burstOk = burst[0].status == 200 && burst[1].status == 200 && burst[2].status == 200 && burst[3].status == 404
if (burstOk) {
  passed = passed + 1
  println("[PASS] 14. Concurrent Async.all 4-request burst -> 200, 200, 200, 404")
} else {
  failed = failed + 1
  println("[FAIL] 14. Concurrent Async.all burst returned unexpected status codes")
}

// 15. Admin DELETE + updated stats check
let r15 = req("DELETE", "/api/v1/tasks/3", "adm_secret_1", "")
assertEq("15. Admin DELETE /tasks/3", r15.status, 200, r15.body, "\\"deleted\\":true")

// 16. Rate limiter middleware enforcement (2 allowed, 3rd returns 429)
let rlHeaders = Map.new()
let _cid = Map.set(rlHeaders, "X-Client-Id", "cli-test")
let _rl1 = Async.await(HTTP.fetchWith("GET", String.concat(baseUrl, "/limited"), rlHeaders, ""))
let _rl2 = Async.await(HTTP.fetchWith("GET", String.concat(baseUrl, "/limited"), rlHeaders, ""))
let rl3 = Async.await(HTTP.fetchWith("GET", String.concat(baseUrl, "/limited"), rlHeaders, ""))
assertEq("16. Rate limiter 3rd request -> 429", rl3.status, 429, rl3.body, "rate limit")

// 9. Drain structured request logs from logger middleware channel
Channel.close(logCh)
let mut logCount = 0
let mut draining = true
while (draining) {
  match (Channel.tryRecv(logCh)) {
    Some(entry) => {
      logCount = logCount + 1
      println(String.concat("  log> ", entry))
    }
    None => { draining = false }
  }
}

close(app)
println(String.concat("Logs drained: ", to_string(logCount)))
println(String.concat("Summary: ", String.concat(to_string(passed), String.concat("/", String.concat(to_string(passed + failed), " scenarios passed")))))
println("=== Done ===")
`;

export function buildExpressApiFiles(): Record<string, string> {
  return {
    'typelang.jsonc': TYPELANG_JSONC,
    'packages/express/types.tl': EXPRESS_TYPES_TL,
    'packages/express/json.tl': EXPRESS_JSON_TL,
    'packages/express/query.tl': EXPRESS_QUERY_TL,
    'packages/express/response.tl': EXPRESS_RESPONSE_TL,
    'packages/express/router.tl': EXPRESS_ROUTER_TL,
    'packages/express/middleware.tl': EXPRESS_MIDDLEWARE_TL,
    'packages/express/app.tl': EXPRESS_APP_TL,
    'src/store.tl': STORE_TL,
    'src/routes/health.tl': ROUTE_HEALTH_TL,
    'src/routes/projects.tl': ROUTE_PROJECTS_TL,
    'src/routes/tasks.tl': ROUTE_TASKS_TL,
    'src/main.tl': MAIN_TL,
  };
}
