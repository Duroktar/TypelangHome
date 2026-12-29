// ============================================================================
// TypeLang IDE Workspace Persistence Store (localStorage + Starter Templates)
// ============================================================================

import { VirtualSystemHost } from '../../lang/vfs';
import {
  IncrementalCacheSnapshot,
  parseCacheSnapshot,
} from '../../lang/incremental_cache';
import { EXAMPLES } from '../../lang/examples';
import { stringifyLockfile } from '../../lang/manifest';
import { buildExpressApiFiles } from './expressWorkspace';

export interface IdeProjectRecord {
  id: string;
  name: string;
  description: string;
  templateKey?: string;
  files: Record<string, string>; // Relative to /project, e.g. "src/main.tl", "typelang.jsonc"
  openTabs: string[];
  activeFile: string;
  updatedAt: string;
}

const WORKSPACES_STORAGE_KEY = 'typelang_ide_workspaces_v1';
const ACTIVE_WORKSPACE_KEY = 'typelang_ide_active_workspace_v1';
const GLOBAL_CACHE_STORAGE_KEY = 'typelang_ide_global_cache_v1';
const SEEDED_STARTERS_KEY = 'typelang_ide_seeded_starters_v1';

export const IDE_PROJECT_ROOT = '/project';

function buildGistManifestFiles(): Record<string, string> {
  const ex51 = EXAMPLES.find(e => e.id === 'manifest_aliases_and_gist');
  const map: Record<string, string> = {};
  if (ex51?.files) {
    for (const f of ex51.files) {
      map[f.name] = f.content;
    }
    return map;
  }
  return {
    'typelang.jsonc': '{\n  "name": "manifest-gist-demo",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": { "@/*": "src/*" },\n  "dependencies": {}\n}\n',
    'src/main.tl': 'println("TypeLang IDE ready.");\n',
  };
}

function buildExportPrivacyFiles(): Record<string, string> {
  const ex52 = EXAMPLES.find(e => e.id === 'export_privacy_and_modules');
  const map: Record<string, string> = {};
  if (ex52?.files) {
    for (const f of ex52.files) {
      map[f.name] = f.content;
    }
    return map;
  }
  return {
    'typelang.toml': 'name = "export-privacy-vault"\nversion = "0.1.0"\nentry = "src/main.tl"\n\n[paths]\n"@/*" = "src/*"\n',
    'src/main.tl': 'println("Export privacy vault ready.");\n',
  };
}

function buildInteractiveCanvasFiles(): Record<string, string> {
  const ex55 = EXAMPLES.find(e => e.id === 'extern_ffi_and_dom_preview');
  const mainCode = ex55?.code || 'println("Hello TypeLang DOM");\n';
  return {
    'typelang.jsonc': `// Interactive TypeLang DOM Application Manifest\n{\n  "name": "dom-telemetry-card",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": {\n    "@/*": "src/*"\n  },\n  "dependencies": {}\n}\n`,
    'src/main.tl': mainCode,
  };
}

// Exact snapshot uploaded to pastecn via POST https://pastecn.com/api/v1/snippets
// Snippet ID: dyUEOud1
// View URL:   https://pastecn.com/p/dyUEOud1
// API URL:    https://pastecn.com/api/v1/snippets/dyUEOud1
// Registry:   https://pastecn.com/r/dyUEOud1
function buildPastecnStatsFiles(): Record<string, string> {
  return {
    'typelang.jsonc': `// Multi-file project consuming the uploaded pastecn snippet (dyUEOud1)\n// Source: https://pastecn.com/p/dyUEOud1\n// Note: External manifest "dependencies" remain Git/Gist-only by policy,\n// so this vendored snippet is mapped cleanly via "paths".\n{\n  "name": "pastecn-stats-showcase",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": {\n    "@/*": "src/*",\n    "@stats/*": "vendor/pastecn/dyUEOud1/*",\n  },\n}\n`,
    'vendor/pastecn/dyUEOud1/typelang.toml': `name = "typelang-math-stats"\nversion = "1.0.0"\nentry = "lib.tl"\n`,
    'vendor/pastecn/dyUEOud1/lib.tl': `// TypeLang Library Module: Statistics & Interpolation Utilities\n// Dual-backend compatible: Evaluator, JavaScript, and Core IR -> LLVM SSA.\nexport type Stats = {\n  count: number,\n  total: number,\n  minVal: number,\n  maxVal: number\n}\n\nexport function clamp(x: number, lo: number, hi: number): number {\n  if (x < lo) { lo } else if (x > hi) { hi } else { x }\n}\n\nexport function lerp(a: number, b: number, t: number): number {\n  a + (b - a) * clamp(t, 0, 1)\n}\n\nexport function emptyStats(): Stats {\n  { count: 0, total: 0, minVal: 0, maxVal: 0 }\n}\n\nexport function pushStat(acc: Stats, value: number): Stats {\n  if (acc.count == 0) {\n    { count: 1, total: value, minVal: value, maxVal: value }\n  } else {\n    let nextMin = if (value < acc.minVal) { value } else { acc.minVal };\n    let nextMax = if (value > acc.maxVal) { value } else { acc.maxVal };\n    { count: acc.count + 1, total: acc.total + value, minVal: nextMin, maxVal: nextMax }\n  }\n}\n\nexport function mean(acc: Stats): number {\n  if (acc.count == 0) { 0 } else { acc.total / acc.count }\n}\n`,
    'src/main.tl': `import { Stats, clamp, lerp, emptyStats, pushStat, mean } from "@stats/lib";\n\nlet s0: Stats = emptyStats();\nlet s1: Stats = pushStat(s0, 12);\nlet s2: Stats = pushStat(s1, 18);\nlet s3: Stats = pushStat(s2, 25);\nlet s4: Stats = pushStat(s3, 10);\nlet stats: Stats = pushStat(s4, 35);\n\nprintln("=== pastecn Snippet Module (dyUEOud1) ===");\nprintln("Source: https://pastecn.com/p/dyUEOud1");\nprintln(concat("Count = ", to_string(stats.count)));\nprintln(concat("Total = ", to_string(stats.total)));\nprintln(concat("Mean = ", to_string(mean(stats))));\nprintln(concat("Range = ", concat(to_string(stats.minVal), concat("..", to_string(stats.maxVal)))));\nprintln(concat("Clamped = ", to_string(clamp(120, 0, 100))));\nprintln(concat("Lerp(0, 100, 0.25) = ", to_string(lerp(0, 100, 0.25))));\n`,
  };
}

function buildHttpNetServerFiles(): Record<string, string> {
  return {
    'typelang.jsonc': `// Multi-file Concurrent HTTP Server & Pluggable Async/Thread Showcase
// Runs in Browser Preview (virtual loopback + Web Task Pool), Node (http + worker pool),
// Evaluator, LLVM SSA VM, and Native C11/LLVM (pthreads + non-blocking TCP sockets).
// Optional env var: TYPELANG_FETCH_URL="https://example.com"
{
  "name": "http-net-server",
  "version": "0.1.0",
  "entry": "src/main.tl",
  "paths": {
    "@/*": "src/*"
  },
  "dependencies": {}
}
`,
    'src/client.tl': `// Non-blocking HTTP Client Helpers returning Future<HttpResponse> / Future<string>
import HTTP
import Async
import Map

export function buildApiUrl(base: string, path: string, queryVal: string): string {
  String.concat(base, String.concat(path, String.concat("?q=", HTTP.urlEncode(queryVal))))
}

export function fetchWithHeaders(method: string, url: string, body: string): Future<HttpResponse> {
  let headers = Map.new()
  let _h1 = Map.set(headers, "User-Agent", "TypeLang-AsyncHTTP/2.0")
  let _h2 = Map.set(headers, "Accept", "application/json")
  HTTP.fetchWith(method, url, headers, body)
}

export function fetchBodyAsync(url: string): Future<string> {
  Async.spawn(() => {
    let res = Async.await(HTTP.fetch(url))
    res.body
  })
}
`,
    'src/server.tl': `// Concurrent HTTP Server Router with Non-Blocking Server-to-Server Fetch
import HTTP
import Async
import Channel
import Sync
import JSON
import Map
import String

export function makeServerHandler(
  hits: Atomic,
  logCh: Channel<string>,
  baseUrlBox: Mutex<string>
): (req: HttpRequest) => HttpServerResponse {
  (req: HttpRequest) => {
    let seq = Sync.add(hits, 1)
    let clientTag = Map.get(req.headers, "accept")
    let _logged = Channel.send(
      logCh,
      String.concat("#", String.concat(to_string(seq), String.concat(" ", String.concat(req.method, String.concat(" ", String.concat(req.path, String.concat(" [accept=", String.concat(clientTag, "]"))))))))
    )

    if (req.method == "GET" && req.path == "/health") {
      HTTP.json(200, String.concat("{\\"status\\":\\"ok\\",\\"hits\\":", String.concat(to_string(seq), "}")))
    } else if (req.method == "GET" && req.path == "/quote") {
      HTTP.json(200, "{\\"quote\\":\\"Concurrent TypeLang HTTP\\",\\"mode\\":\\"non-blocking\\"}")
    } else if (req.method == "GET" && req.path == "/aggregate") {
      let baseUrl = Sync.get(baseUrlBox)
      let upstream = Async.await(HTTP.fetch(String.concat(baseUrl, "/quote")))
      HTTP.json(
        200,
        String.concat(
          "{\\"seq\\":",
          String.concat(
            to_string(seq),
            String.concat(",\\"upstreamStatus\\":", String.concat(to_string(upstream.status), String.concat(",\\"upstreamBody\\":", String.concat(JSON.stringify(upstream.body), "}"))))
          )
        )
      )
    } else if (req.method == "POST" && req.path == "/echo") {
      HTTP.json(201, String.concat("{\\"echo\\":", String.concat(JSON.stringify(req.body), "}")))
    } else {
      HTTP.json(404, "{\\"error\\":\\"not found\\"}")
    }
  }
}
`,
    'src/main.tl': `import HTTP
import Net
import OS
import Async
import Thread
import Channel
import Sync
import String
import Array
import { buildApiUrl, fetchBodyAsync, fetchWithHeaders } from "@/client"
import { makeServerHandler } from "@/server"

println("=== TypeLang Concurrent HTTP & Pluggable Runtime Showcase ===")

// 1. Runtime & Network Diagnostics
let cpus = Thread.cpuCount()
let tid = Thread.currentId()
println(String.concat("Runtime CPUs=", String.concat(to_string(cpus), String.concat(" mainThreadId=", to_string(tid)))))

let sampleUrl = buildApiUrl("https://api.example.com:8443", "/v1/search", "async http&v=2")
let parsed = Net.parseUrl(sampleUrl)
println(String.concat("Parsed URL -> ", String.concat(parsed.protocol, String.concat("://", String.concat(parsed.host, String.concat(":", String.concat(to_string(parsed.port), String.concat(parsed.path, String.concat("?", HTTP.urlDecode(parsed.query))))))))))
println(String.concat("Resolved localhost -> ", Net.resolve("localhost")))

// 2. Shared Synchronization Primitives (Atomic counter, Mutex, Typed Channel)
let hits = Sync.newAtomic(0)
let logCh = Channel.unbounded()
let baseUrlBox = Sync.newMutex("")

// 3. Start Non-Blocking Concurrent HTTP Server
let handler = makeServerHandler(hits, logCh, baseUrlBox)
let srv = HTTP.serveAsync(0, handler)
let port = HTTP.serverPort(srv)
let baseUrl = String.concat("http://127.0.0.1:", to_string(port))
Sync.set(baseUrlBox, baseUrl)
println(String.concat("HTTP.serveAsync listening on ephemeral port > 0: ", to_string(port > 0)))

// 4. Concurrent Client Fan-Out (Async.all + Server-to-Server HTTP.fetch in /aggregate)
let batch = Async.all([
  HTTP.fetch(String.concat(baseUrl, "/health")),
  HTTP.fetch(String.concat(baseUrl, "/aggregate")),
  fetchWithHeaders("POST", String.concat(baseUrl, "/echo"), "concurrent-payload")
])
let responses = Async.await(batch)

let mut idx = 0
while (idx < Array.len(responses)) {
  let r = responses[idx]
  println(String.concat("Client[", String.concat(to_string(idx), String.concat("] status=", String.concat(to_string(r.status), String.concat(" body=", r.body))))))
  idx = idx + 1
}

// 5. Off-thread Worker Task (Thread.spawn / Thread.join) + Composed Async Helper
let worker = Thread.spawn(() => {
  let _sent = Channel.send(logCh, "worker-thread heartbeat")
  21 * 2
})
let quoteText = Async.await(fetchBodyAsync(String.concat(baseUrl, "/quote")))
println(String.concat("fetchBodyAsync(/quote) -> ", quoteText))

let joined = Thread.join(worker)
match (joined) {
  Ok(val) => println(String.concat("Thread.join result -> ", to_string(val)))
  Err(e) => println(String.concat("Thread.join error -> ", e))
}

// 6. Optional External Outbound Fetch via TYPELANG_FETCH_URL
let extUrl = OS.env("TYPELANG_FETCH_URL")
if (String.len(extUrl) > 0) {
  let extRes = Async.await(HTTP.fetch(extUrl))
  println(String.concat("External fetch status=", to_string(extRes.status)))
}

// 7. Drain Request Telemetry Channel & Clean Shutdown
Channel.close(logCh)
println(String.concat("Total server hits recorded atomically: ", to_string(Sync.load(hits))))
let mut draining = true
while (draining) {
  match (Channel.tryRecv(logCh)) {
    Some(entry) => println(String.concat("Log -> ", entry))
    None => { draining = false }
  }
}

HTTP.stopServer(srv)
println("=== Done ===")
`,
  };
}

function buildBlankProjectFiles(pkgName: string): Record<string, string> {
  const cleanName = pkgName.toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'my-app';
  return {
    'typelang.toml': `# TypeLang Project Manifest\nname = "${cleanName}"\nversion = "0.1.0"\nentry = "src/main.tl"\n\n[paths]\n"@/*" = "src/*"\n\n[dependencies]\n`,
    'src/greet.tl': `/// Exported greeting helper\nexport function greet(name: string): string {\n  concat("Hello from ", concat(name, "!"))\n}\n`,
    'src/main.tl': `import { greet } from "@/greet";\n\nprintln(greet("${cleanName}"));\n`,
  };
}

export function createStarterWorkspaces(): IdeProjectRecord[] {
  const now = new Date().toISOString();
  const gistFiles = buildGistManifestFiles();
  const privacyFiles = buildExportPrivacyFiles();
  const domFiles = buildInteractiveCanvasFiles();

  // Compute lockfile cleanly if missing
  if (!gistFiles['typelang.lock'] && gistFiles['vendor/gist.github.com/typelang-demos/vec2-utils/lib.tl']) {
    const tmp = new VirtualSystemHost({}, null);
    for (const [k, v] of Object.entries(gistFiles)) {
      if (k.startsWith('vendor/gist.github.com/typelang-demos/vec2-utils/')) {
        tmp.writeFile('/' + k, v);
      }
    }
    const integrity = tmp.computeDirectorySha256('/vendor/gist.github.com/typelang-demos/vec2-utils');
    gistFiles['typelang.lock'] = stringifyLockfile({
      version: 1,
      packages: {
        'gist.github.com/typelang-demos/vec2-utils': {
          canonical: 'gist.github.com/typelang-demos/vec2-utils',
          url: 'https://gist.github.com/typelang-demos/vec2-utils.git',
          requestedRef: 'main',
          commit: '9f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c',
          integrity,
        },
      },
    });
  }

  return [
    {
      id: 'ws_gist_manifest',
      name: 'manifest-gist-showcase',
      description: 'JSONC manifest, @/* aliases, typelang.lock & vendored GitHub Gist module',
      templateKey: 'gist',
      files: gistFiles,
      openTabs: ['src/main.tl', 'src/physics.tl', 'typelang.jsonc', 'typelang.lock'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
    {
      id: 'ws_privacy_vault',
      name: 'export-privacy-vault',
      description: 'TOML manifest enforcing strict per-file export privacy & namespace modules',
      templateKey: 'privacy',
      files: privacyFiles,
      openTabs: ['src/main.tl', 'src/crypto/vault.tl', 'typelang.toml'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
    {
      id: 'ws_dom_preview',
      name: 'ffi-dom-telemetry',
      description: 'Typed VDOM dashboard & GADT state card executable in Live Preview',
      templateKey: 'dom',
      files: domFiles,
      openTabs: ['src/main.tl', 'typelang.jsonc'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
    {
      id: 'ws_pastecn_stats',
      name: 'pastecn-math-stats',
      description: 'Vendored TypeLang statistics library uploaded to pastecn (dyUEOud1) via @stats/* aliases',
      templateKey: 'pastecn',
      files: buildPastecnStatsFiles(),
      openTabs: ['src/main.tl', 'vendor/pastecn/dyUEOud1/lib.tl', 'typelang.jsonc'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
    {
      id: 'ws_http_net_server',
      name: 'http-net-server',
      description: 'Multi-file concurrent HTTP server with Async.all fetch, Thread/Channel/Sync, and pluggable runtime support',
      templateKey: 'http-net',
      files: buildHttpNetServerFiles(),
      openTabs: ['src/main.tl', 'src/server.tl', 'src/client.tl', 'typelang.jsonc'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
    {
      id: 'ws_express_api',
      name: 'express-rest-api',
      description: 'Full Express-alike framework (@express/*) with Router, :params, middleware/error chain, JSON parser & PulseBoard REST API',
      templateKey: 'express',
      files: buildExpressApiFiles(),
      openTabs: ['src/main.tl', 'packages/express/router.tl', 'packages/express/middleware.tl', 'src/routes/tasks.tl', 'typelang.jsonc'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    },
  ];
}

export function createNewWorkspaceProject(name: string, template: 'blank' | 'jsonc' = 'jsonc'): IdeProjectRecord {
  const id = `ws_${Date.now().toString(36)}`;
  const now = new Date().toISOString();
  const cleanName = name.trim() || 'typelang-app';

  if (template === 'jsonc') {
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'typelang-app';
    return {
      id,
      name: cleanName,
      description: 'Custom TypeLang workspace (typelang.jsonc)',
      files: {
        'typelang.jsonc': `// TypeLang JSONC Project Manifest\n{\n  "name": "${slug}",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": {\n    "@/*": "src/*"\n  },\n  "dependencies": {}\n}\n`,
        'src/helpers.tl': `export function double(n: number): number {\n  n * 2\n}\n`,
        'src/main.tl': `import { double } from "@/helpers";\n\nprintln(concat("Result = ", to_string(double(21))));\n`,
      },
      openTabs: ['src/main.tl', 'src/helpers.tl', 'typelang.jsonc'],
      activeFile: 'src/main.tl',
      updatedAt: now,
    };
  }

  return {
    id,
    name: cleanName,
    description: 'Custom TypeLang workspace (typelang.toml)',
    files: buildBlankProjectFiles(cleanName),
    openTabs: ['src/main.tl', 'src/greet.tl', 'typelang.toml'],
    activeFile: 'src/main.tl',
    updatedAt: now,
  };
}

export function loadSavedWorkspaces(): IdeProjectRecord[] {
  try {
    const raw = localStorage.getItem(WORKSPACES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const list = parsed as IdeProjectRecord[];
        let seededIds: string[] = [];
        try {
          const rawSeeded = localStorage.getItem(SEEDED_STARTERS_KEY);
          if (rawSeeded) seededIds = JSON.parse(rawSeeded) as string[];
        } catch {
          // Ignore malformed seeded marker list
        }
        const newlySeeded: string[] = [];
        for (const starterId of ['ws_pastecn_stats', 'ws_http_net_server', 'ws_express_api']) {
          if (!seededIds.includes(starterId) && !list.some(w => w.id === starterId)) {
            const starter = createStarterWorkspaces().find(w => w.id === starterId);
            if (starter) {
              list.push(starter);
              newlySeeded.push(starterId);
            }
          }
        }
        if (newlySeeded.length > 0) {
          saveWorkspaces(list);
          try {
            localStorage.setItem(SEEDED_STARTERS_KEY, JSON.stringify([...seededIds, ...newlySeeded]));
          } catch {
            // Ignore quota errors on starter tracking key
          }
        }
        return list;
      }
    }
  } catch {
    // Fallback cleanly to starter workspaces
  }
  const starters = createStarterWorkspaces();
  saveWorkspaces(starters);
  try {
    localStorage.setItem(SEEDED_STARTERS_KEY, JSON.stringify(starters.map(s => s.id)));
  } catch {
    // Ignore quota errors on starter tracking key
  }
  return starters;
}

export function saveWorkspaces(workspaces: IdeProjectRecord[]): void {
  try {
    localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function loadActiveWorkspaceId(workspaces: IdeProjectRecord[]): string {
  try {
    const saved = localStorage.getItem(ACTIVE_WORKSPACE_KEY);
    if (saved && workspaces.some(w => w.id === saved)) {
      return saved;
    }
  } catch {
    // localStorage may be unavailable in private/sandboxed browser contexts
  }
  return workspaces[0]?.id || '';
}

export function saveActiveWorkspaceId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
  } catch {
    // Ignore quota or disabled-storage errors when persisting UI preference
  }
}

export function loadGlobalCacheFiles(): Record<string, string> {
  try {
    const raw = localStorage.getItem(GLOBAL_CACHE_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    }
  } catch (err: unknown) {
    console.warn('[TypeLang IDE] Ignoring unreadable package cache in localStorage:', err);
  }
  return {};
}

export function saveGlobalCacheFiles(files: Record<string, string>): void {
  try {
    localStorage.setItem(GLOBAL_CACHE_STORAGE_KEY, JSON.stringify(files));
  } catch (err: unknown) {
    console.warn('[TypeLang IDE] Failed to persist package cache to localStorage:', err);
  }
}

/**
 * Hydrates a VirtualSystemHost with `/project/...` files and shared `/.typelang/cache/git/...` cache.
 */
export function buildHostFromWorkspace(project: IdeProjectRecord): VirtualSystemHost {
  const host = new VirtualSystemHost({}, '/.typelang/cache/git');
  const cachedFiles = loadGlobalCacheFiles();
  for (const [absPath, content] of Object.entries(cachedFiles)) {
    if (absPath.startsWith('/.typelang/')) {
      host.writeFile(absPath, content);
    }
  }
  host.mkdir(IDE_PROJECT_ROOT);
  for (const [relPath, content] of Object.entries(project.files)) {
    const cleanRel = relPath.replace(/^\/+/, '');
    host.writeFile(`${IDE_PROJECT_ROOT}/${cleanRel}`, content);
  }
  return host;
}

/**
 * Extracts `/project/...` files and `/.typelang/...` cache back out after CLI or editor mutations.
 */
export function extractWorkspaceAndCacheFromHost(
  host: VirtualSystemHost
): { projectFiles: Record<string, string>; cacheFiles: Record<string, string> } {
  const projectFiles: Record<string, string> = {};
  const cacheFiles: Record<string, string> = {};
  const prefix = `${IDE_PROJECT_ROOT}/`;

  for (const [absPath, content] of Object.entries(host.snapshotFiles())) {
    if (absPath.startsWith(prefix)) {
      projectFiles[absPath.slice(prefix.length)] = content;
    } else if (absPath.startsWith('/.typelang/')) {
      cacheFiles[absPath] = content;
    }
  }

  return { projectFiles, cacheFiles };
}

const COMPILE_CACHE_KEY_PREFIX = 'typelang_ide_compile_cache_v1:';

export function loadCompileCacheSnapshot(workspaceId: string): IncrementalCacheSnapshot | null {
  try {
    const raw = localStorage.getItem(`${COMPILE_CACHE_KEY_PREFIX}${workspaceId}`);
    if (!raw) return null;
    return parseCacheSnapshot(raw);
  } catch {
    return null;
  }
}

export function saveCompileCacheSnapshot(workspaceId: string, snapshot: IncrementalCacheSnapshot): void {
  try {
    localStorage.setItem(`${COMPILE_CACHE_KEY_PREFIX}${workspaceId}`, JSON.stringify(snapshot));
  } catch {
    // Non-fatal: quota limits must not interrupt editing
  }
}

export function clearCompileCacheSnapshot(workspaceId: string): void {
  try {
    localStorage.removeItem(`${COMPILE_CACHE_KEY_PREFIX}${workspaceId}`);
  } catch {
    // Ignore storage removal errors
  }
}
