// ============================================================================
// TypeLang CLI - Version Manager, Release Resolver & Project Pin Store
// Node.js only (never imported by browser bundles).
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import https from 'https';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { unzipSync } from 'fflate';
import {
  MANIFEST_FILENAMES,
  TYPELANG_VERSION_FILENAME,
  ManifestFormat,
  findManifestInHost,
  upsertTypeLangVersionInManifestText,
} from '../lang/manifest';
import { NodeSystemHost } from '../lang/workspace';
import { TYPELANG_VERSION } from '../lang/version';

export type CompilerPlatformId = 'macos' | 'linux' | 'windows';
export type ArtifactId = 'cli' | 'native' | 'wasm-wasi' | 'wasm-js';

export interface ReleaseAssetInfo {
  id: ArtifactId;
  filename: string;
  url: string;
  sizeBytes?: number;
  sha256?: string;
  format?: 'tar.gz' | 'zip' | 'bin' | 'wasm';
  loaderFilename?: string;
  loaderUrl?: string;
  loaderSha256?: string;
}

export interface RemoteReleaseInfo {
  version: string;
  tag: string;
  source: 'github-release' | 'manifest';
  publishedAt?: string;
  prerelease?: boolean;
  notes?: string;
  assets: Partial<Record<ArtifactId, ReleaseAssetInfo>>;
  platformAssets: Partial<Record<CompilerPlatformId, ReleaseAssetInfo>>;
}

export interface InstallRecord {
  version: string;
  installedAt: string;
  source: 'github-release' | 'manifest' | 'migrated' | 'local';
  artifacts: ArtifactId[];
  digests: Partial<Record<string, string>>;
  platform?: CompilerPlatformId;
}

export interface VersionStoreState {
  activeVersion?: string;
  lastCheckedAt?: string;
  repo?: string;
}

export interface InstalledVersionEntry {
  version: string;
  dir: string;
  active: boolean;
  pinned: boolean;
  artifacts: ArtifactId[];
  installedAt?: string;
  source?: string;
  sizeBytes: number;
}

export interface ProjectPinSource {
  kind: 'dotfile' | 'manifest';
  filePath: string;
  rawValue: string;
  version: string | null;
  error?: string;
}

export interface ProjectPinResult {
  /** Winning pin (dotfile takes precedence over manifest when both exist) */
  active: ProjectPinSource | null;
  dotfile: ProjectPinSource | null;
  manifest: ProjectPinSource | null;
  /** True when both dotfile and manifest specify different valid versions */
  conflict: boolean;
  /** Human-readable conflict or validation warning */
  warning?: string;
}

export interface PinMismatchCheckResult {
  pin: ProjectPinResult;
  runningVersion: string;
  mismatch: boolean;
  strict: boolean;
  suppressed: boolean;
  installedLocally: boolean;
  fixCommand?: string;
  message?: string;
}

export const DEFAULT_RELEASE_REPO = 'Duroktar/TypelangHome';
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const MAX_REDIRECTS = 5;
const DEFAULT_HTTP_TIMEOUT_MS = 25000;

// ============================================================================
// Semver Validation & Comparison
// ============================================================================

export function normalizeVersion(raw: string): string | null {
  const trimmed = raw.trim().replace(/^v/i, '');
  if (!trimmed || trimmed.length > 64) return null;
  if (!SEMVER_RE.test(trimmed)) return null;
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) return null;
  return trimmed;
}

export function assertValidVersion(raw: string, label = 'version'): string {
  const norm = normalizeVersion(raw);
  if (!norm) {
    throw new Error(`Invalid ${label} '${raw}'. Expected semver format like 0.7.0.`);
  }
  return norm;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemver(v: string): ParsedSemver | null {
  const norm = normalizeVersion(v);
  if (!norm) return null;
  const m = SEMVER_RE.exec(norm);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

/** Returns > 0 if a > b, < 0 if a < b, 0 if equal (ignores build metadata). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = pa.prerelease[i];
    const bi = pb.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai.localeCompare(bi);
  }
  return 0;
}

// ============================================================================
// Environment Paths & Config
// ============================================================================

export function getHostPlatformId(): CompilerPlatformId {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

export function getTypeLangHome(): string {
  if (process.env.TYPELANG_HOME && process.env.TYPELANG_HOME.trim()) {
    return path.resolve(process.env.TYPELANG_HOME.trim());
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'TypeLang');
  }
  return path.join(os.homedir(), '.local', 'share', 'typelang');
}

export function getTypeLangBinDir(): string {
  if (process.env.TYPELANG_BIN_DIR && process.env.TYPELANG_BIN_DIR.trim()) {
    return path.resolve(process.env.TYPELANG_BIN_DIR.trim());
  }
  if (process.platform === 'win32') {
    return path.join(getTypeLangHome(), 'bin');
  }
  return path.join(os.homedir(), '.local', 'bin');
}

export function getVersionsDir(): string {
  return path.join(getTypeLangHome(), 'versions');
}

export function getCurrentLinkPath(): string {
  return path.join(getTypeLangHome(), 'current');
}

export function getStatePath(): string {
  return path.join(getTypeLangHome(), 'state.json');
}

export function getReleaseRepo(): string {
  const custom = process.env.TYPELANG_RELEASE_REPO?.trim();
  if (custom && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(custom)) {
    return custom;
  }
  return DEFAULT_RELEASE_REPO;
}

function getApiBaseUrl(): string {
  const custom = process.env.TYPELANG_RELEASE_API_BASE?.trim();
  if (custom) return custom.replace(/\/+$/, '');
  return 'https://api.github.com';
}

function getRawBaseUrl(): string {
  const custom = process.env.TYPELANG_RAW_BASE?.trim();
  if (custom) return custom.replace(/\/+$/, '');
  return `https://raw.githubusercontent.com/${getReleaseRepo()}/main/public/downloads`;
}

function getGitHubToken(): string | undefined {
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  return token || undefined;
}

function isLocalhostUrl(parsed: URL): boolean {
  return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
}

function isCustomLocalOverride(): boolean {
  const api = process.env.TYPELANG_RELEASE_API_BASE?.trim() || '';
  const raw = process.env.TYPELANG_RAW_BASE?.trim() || '';
  for (const val of [api, raw]) {
    if (!val) continue;
    try {
      const u = new URL(val);
      if (u.protocol === 'http:' && isLocalhostUrl(u)) return true;
    } catch {
      // ignore invalid override here; validated per request
    }
  }
  return false;
}

function validateDownloadUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && isLocalhostUrl(parsed) && isCustomLocalOverride()) {
    return parsed;
  }
  throw new Error(`Refusing insecure download URL '${rawUrl}'. Only HTTPS is allowed.`);
}

// ============================================================================
// HTTP Helpers (Zero external dependencies, supports redirects & auth)
// ============================================================================

function makeRequestHeaders(url: URL, accept?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': `typelang-cli/${TYPELANG_VERSION}`,
  };
  if (accept) headers['Accept'] = accept;
  const token = getGitHubToken();
  if (token && (url.hostname === 'api.github.com' || url.hostname === 'github.com')) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

function httpGetBuffer(
  rawUrl: string,
  options: { accept?: string; timeoutMs?: number; redirects?: number } = {}
): Promise<Buffer> {
  const parsed = validateDownloadUrl(rawUrl);
  const redirects = options.redirects ?? 0;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const client = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = client.get(
      parsed,
      { headers: makeRequestHeaders(parsed, options.accept), timeout: timeoutMs },
      res => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error(`Too many redirects fetching ${rawUrl}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          httpGetBuffer(nextUrl, { ...options, redirects: redirects + 1 }).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          const chunks: Buffer[] = [];
          res.on('data', c => chunks.push(Buffer.from(c)));
          res.on('end', () => {
            const detail = Buffer.concat(chunks).toString('utf8').slice(0, 200).trim();
            reject(new Error(`HTTP ${status} from ${parsed.hostname}${parsed.pathname}${detail ? `: ${detail}` : ''}`));
          });
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(Buffer.from(c)));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms: ${rawUrl}`));
    });
    req.on('error', reject);
  });
}

async function httpGetJson<T = any>(rawUrl: string, accept = 'application/vnd.github+json'): Promise<T> {
  const buf = await httpGetBuffer(rawUrl, { accept });
  return JSON.parse(buf.toString('utf8')) as T;
}

export async function downloadToFile(
  rawUrl: string,
  destPath: string,
  options: {
    expectedSha256?: string;
    onProgress?: (received: number, total?: number) => void;
    timeoutMs?: number;
    redirects?: number;
  } = {}
): Promise<{ sizeBytes: number; sha256: string }> {
  const parsed = validateDownloadUrl(rawUrl);
  const redirects = options.redirects ?? 0;
  const timeoutMs = options.timeoutMs ?? 60000;
  const client = parsed.protocol === 'https:' ? https : http;

  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  return new Promise((resolve, reject) => {
    const req = client.get(
      parsed,
      { headers: makeRequestHeaders(parsed, 'application/octet-stream'), timeout: timeoutMs },
      res => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error(`Too many redirects downloading ${rawUrl}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          downloadToFile(nextUrl, destPath, { ...options, redirects: redirects + 1 }).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} downloading ${rawUrl}`));
          return;
        }

        const totalHeader = res.headers['content-length'];
        const total = totalHeader ? Number(totalHeader) : undefined;
        let received = 0;
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(destPath);

        res.on('data', chunk => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          received += buf.length;
          hash.update(buf);
          if (options.onProgress) options.onProgress(received, total);
        });
        res.on('error', err => {
          out.destroy();
          reject(err);
        });
        out.on('error', reject);
        out.on('finish', () => {
          const sha256 = hash.digest('hex');
          if (options.expectedSha256) {
            const expected = options.expectedSha256.trim().toLowerCase().replace(/^sha256:/, '');
            if (sha256.toLowerCase() !== expected) {
              try { fs.unlinkSync(destPath); } catch {}
              reject(new Error(
                `SHA-256 verification failed for ${path.basename(destPath)}.\n` +
                `  Expected: ${expected}\n` +
                `  Actual:   ${sha256}`
              ));
              return;
            }
          }
          resolve({ sizeBytes: received, sha256 });
        });
        res.pipe(out);
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out after ${timeoutMs}ms: ${rawUrl}`));
    });
    req.on('error', reject);
  });
}

// ============================================================================
// Release Resolution (GitHub Releases API + Raw Manifest Fallback)
// ============================================================================

function parseDigestSha256(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const m = raw.trim().match(/^(?:sha256:)?([0-9a-fA-F]{64})$/);
  return m ? m[1].toLowerCase() : undefined;
}

function buildReleaseFromManifests(
  compilerManifest: any | null,
  nativeManifest: any | null,
  source: 'github-release' | 'manifest',
  tagOverride?: string,
  meta?: { publishedAt?: string; prerelease?: boolean; notes?: string },
  assetUrlMap?: Map<string, { url: string; size?: number; digest?: string }>
): RemoteReleaseInfo | null {
  const rawVer = compilerManifest?.version || nativeManifest?.version || tagOverride;
  const version = rawVer ? normalizeVersion(String(rawVer)) : null;
  if (!version) return null;

  const rawBase = getRawBaseUrl();
  const resolveAssetUrl = (filename: string, fallbackUrl?: string): { url: string; size?: number; sha256?: string } => {
    const gh = assetUrlMap?.get(filename);
    if (gh) {
      return { url: gh.url, size: gh.size, sha256: parseDigestSha256(gh.digest) };
    }
    if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) {
      return { url: fallbackUrl };
    }
    return { url: `${rawBase}/${encodeURIComponent(filename)}` };
  };

  const platformAssets: Partial<Record<CompilerPlatformId, ReleaseAssetInfo>> = {};
  const assets: Partial<Record<ArtifactId, ReleaseAssetInfo>> = {};

  if (compilerManifest?.platforms) {
    for (const pid of ['macos', 'linux', 'windows'] as CompilerPlatformId[]) {
      const entry = compilerManifest.platforms[pid];
      if (!entry?.filename) continue;
      const resolved = resolveAssetUrl(entry.filename, entry.downloadUrl);
      platformAssets[pid] = {
        id: 'cli',
        filename: entry.filename,
        url: resolved.url,
        sizeBytes: entry.sizeBytes ?? resolved.size,
        sha256: parseDigestSha256(entry.sha256) ?? resolved.sha256,
        format: entry.format === 'zip' ? 'zip' : 'tar.gz',
      };
    }
  }

  const hostPlat = getHostPlatformId();
  if (platformAssets[hostPlat]) {
    assets.cli = platformAssets[hostPlat];
  }

  if (nativeManifest?.artifacts) {
    const linuxArt = nativeManifest.artifacts['linux-x64'];
    if (linuxArt?.filename) {
      const resolved = resolveAssetUrl(linuxArt.filename, linuxArt.downloadUrl);
      assets.native = {
        id: 'native',
        filename: linuxArt.filename,
        url: resolved.url,
        sizeBytes: linuxArt.sizeBytes ?? resolved.size,
        sha256: parseDigestSha256(linuxArt.sha256) ?? resolved.sha256,
        format: 'bin',
      };
    }
    const wasiArt = nativeManifest.artifacts['wasm-wasi'];
    if (wasiArt?.filename) {
      const resolved = resolveAssetUrl(wasiArt.filename, wasiArt.downloadUrl);
      assets['wasm-wasi'] = {
        id: 'wasm-wasi',
        filename: wasiArt.filename,
        url: resolved.url,
        sizeBytes: wasiArt.sizeBytes ?? resolved.size,
        sha256: parseDigestSha256(wasiArt.sha256) ?? resolved.sha256,
        format: 'wasm',
      };
    }
    const wasmJsArt = nativeManifest.artifacts['wasm-js'];
    if (wasmJsArt?.filename) {
      const resolved = resolveAssetUrl(wasmJsArt.filename, wasmJsArt.downloadUrl);
      const loaderResolved = wasmJsArt.loaderFilename
        ? resolveAssetUrl(wasmJsArt.loaderFilename, wasmJsArt.loaderUrl)
        : undefined;
      assets['wasm-js'] = {
        id: 'wasm-js',
        filename: wasmJsArt.filename,
        url: resolved.url,
        sizeBytes: wasmJsArt.sizeBytes ?? resolved.size,
        sha256: parseDigestSha256(wasmJsArt.sha256) ?? resolved.sha256,
        format: 'wasm',
        loaderFilename: wasmJsArt.loaderFilename,
        loaderUrl: loaderResolved?.url,
        loaderSha256: loaderResolved?.sha256,
      };
    }
  }

  return {
    version,
    tag: tagOverride || `v${version}`,
    source,
    publishedAt: meta?.publishedAt,
    prerelease: meta?.prerelease,
    notes: meta?.notes,
    assets,
    platformAssets,
  };
}

function buildReleaseFromGitHubReleaseObject(rel: any): RemoteReleaseInfo | null {
  if (!rel || rel.draft) return null;
  const tag = String(rel.tag_name || '').trim();
  const version = normalizeVersion(tag);
  if (!version) return null;

  const ghAssets: any[] = Array.isArray(rel.assets) ? rel.assets : [];
  const assetMap = new Map<string, { url: string; size?: number; digest?: string }>();
  for (const a of ghAssets) {
    if (a?.name && a?.browser_download_url) {
      assetMap.set(String(a.name), {
        url: String(a.browser_download_url),
        size: typeof a.size === 'number' ? a.size : undefined,
        digest: typeof a.digest === 'string' ? a.digest : undefined,
      });
    }
  }

  const platformAssets: Partial<Record<CompilerPlatformId, ReleaseAssetInfo>> = {};
  const assets: Partial<Record<ArtifactId, ReleaseAssetInfo>> = {};

  for (const [name, info] of assetMap.entries()) {
    const platMatch = name.match(/^typelang-\d+\.\d+\.\d+.*-(macos|linux|windows)\.(tar\.gz|zip)$/);
    if (platMatch) {
      const pid = platMatch[1] as CompilerPlatformId;
      platformAssets[pid] = {
        id: 'cli',
        filename: name,
        url: info.url,
        sizeBytes: info.size,
        sha256: parseDigestSha256(info.digest),
        format: platMatch[2] === 'zip' ? 'zip' : 'tar.gz',
      };
      continue;
    }
    if (/^typelang-native-\d+\.\d+\.\d+.*-linux-x64$/.test(name)) {
      assets.native = {
        id: 'native',
        filename: name,
        url: info.url,
        sizeBytes: info.size,
        sha256: parseDigestSha256(info.digest),
        format: 'bin',
      };
      continue;
    }
    if (/^typelang-native-\d+\.\d+\.\d+.*-wasm-wasi\.wasm$/.test(name)) {
      assets['wasm-wasi'] = {
        id: 'wasm-wasi',
        filename: name,
        url: info.url,
        sizeBytes: info.size,
        sha256: parseDigestSha256(info.digest),
        format: 'wasm',
      };
      continue;
    }
    if (/^typelang-native-\d+\.\d+\.\d+.*-wasm-js\.wasm$/.test(name)) {
      const loaderName = name.replace(/\.wasm$/, '.mjs');
      const loaderInfo = assetMap.get(loaderName);
      assets['wasm-js'] = {
        id: 'wasm-js',
        filename: name,
        url: info.url,
        sizeBytes: info.size,
        sha256: parseDigestSha256(info.digest),
        format: 'wasm',
        loaderFilename: loaderInfo ? loaderName : undefined,
        loaderUrl: loaderInfo?.url,
        loaderSha256: parseDigestSha256(loaderInfo?.digest),
      };
    }
  }

  const hostPlat = getHostPlatformId();
  if (platformAssets[hostPlat]) {
    assets.cli = platformAssets[hostPlat];
  }

  return {
    version,
    tag,
    source: 'github-release',
    publishedAt: typeof rel.published_at === 'string' ? rel.published_at : undefined,
    prerelease: Boolean(rel.prerelease),
    notes: typeof rel.body === 'string' ? rel.body : undefined,
    assets,
    platformAssets,
  };
}

/**
 * Enriches a GitHub release object with SHA-256 checksums from attached
 * compiler-manifest.json / native-manifest.json assets if available.
 */
async function enrichGitHubReleaseWithManifestDigests(
  relObj: any,
  info: RemoteReleaseInfo
): Promise<RemoteReleaseInfo> {
  const ghAssets: any[] = Array.isArray(relObj?.assets) ? relObj.assets : [];
  const assetMap = new Map<string, { url: string; size?: number; digest?: string }>();
  for (const a of ghAssets) {
    if (a?.name && a?.browser_download_url) {
      assetMap.set(String(a.name), {
        url: String(a.browser_download_url),
        size: typeof a.size === 'number' ? a.size : undefined,
        digest: typeof a.digest === 'string' ? a.digest : undefined,
      });
    }
  }

  const compilerManifestAsset = assetMap.get('compiler-manifest.json');
  const nativeManifestAsset = assetMap.get('native-manifest.json');
  if (!compilerManifestAsset && !nativeManifestAsset) return info;

  let compilerManifest: any = null;
  let nativeManifest: any = null;
  try {
    if (compilerManifestAsset) compilerManifest = await httpGetJson(compilerManifestAsset.url, 'application/json');
  } catch {}
  try {
    if (nativeManifestAsset) nativeManifest = await httpGetJson(nativeManifestAsset.url, 'application/json');
  } catch {}

  if (!compilerManifest && !nativeManifest) return info;
  const enriched = buildReleaseFromManifests(
    compilerManifest,
    nativeManifest,
    'github-release',
    info.tag,
    { publishedAt: info.publishedAt, prerelease: info.prerelease, notes: info.notes },
    assetMap
  );
  if (!enriched) return info;

  return {
    ...info,
    platformAssets: { ...info.platformAssets, ...enriched.platformAssets },
    assets: { ...info.assets, ...enriched.assets },
  };
}

export async function fetchManifestFallbackRelease(): Promise<RemoteReleaseInfo> {
  const rawBase = getRawBaseUrl();
  let compilerManifest: any = null;
  let nativeManifest: any = null;
  const errors: string[] = [];

  try {
    compilerManifest = await httpGetJson(`${rawBase}/compiler-manifest.json`, 'application/json');
  } catch (err: any) {
    errors.push(`compiler-manifest.json: ${err?.message || String(err)}`);
  }

  try {
    nativeManifest = await httpGetJson(`${rawBase}/native-manifest.json`, 'application/json');
  } catch (err: any) {
    errors.push(`native-manifest.json: ${err?.message || String(err)}`);
  }

  const built = buildReleaseFromManifests(compilerManifest, nativeManifest, 'manifest');
  if (!built) {
    throw new Error(
      `Failed to resolve TypeLang release manifests from ${rawBase}` +
      (errors.length ? ` (${errors.join('; ')})` : '')
    );
  }
  return built;
}

export interface FetchReleasesResult {
  releases: RemoteReleaseInfo[];
  source: 'github-release' | 'manifest';
  fallbackReason?: string;
}

export async function fetchRemoteReleases(
  options: { includePrerelease?: boolean; skipManifestEnrichment?: boolean } = {}
): Promise<FetchReleasesResult> {
  const repo = getReleaseRepo();
  const baseApiUrl = `${getApiBaseUrl()}/repos/${repo}/releases`;
  let fallbackReason: string | undefined;

  try {
    const releases: RemoteReleaseInfo[] = [];
    const seenVersions = new Set<string>();
    const perPage = 100;
    const maxPages = 5;

    for (let page = 1; page <= maxPages; page++) {
      const apiUrl = `${baseApiUrl}?per_page=${perPage}&page=${page}`;
      const rawList = await httpGetJson<any[]>(apiUrl);
      if (!Array.isArray(rawList) || rawList.length === 0) {
        break;
      }

      for (const relObj of rawList) {
        if (!options.includePrerelease && relObj?.prerelease) continue;
        const parsed = buildReleaseFromGitHubReleaseObject(relObj);
        if (!parsed || seenVersions.has(parsed.version)) continue;
        if (Object.keys(parsed.platformAssets).length > 0 || Object.keys(parsed.assets).length > 0) {
          seenVersions.add(parsed.version);
          if (options.skipManifestEnrichment) {
            releases.push(parsed);
          } else {
            releases.push(await enrichGitHubReleaseWithManifestDigests(relObj, parsed));
          }
        }
      }

      if (rawList.length < perPage) {
        break;
      }
    }

    if (releases.length > 0) {
      releases.sort((a, b) => compareSemver(b.version, a.version));
      return { releases, source: 'github-release' };
    }
    fallbackReason = 'No published GitHub Releases with compiler assets found';
  } catch (err: any) {
    fallbackReason = err?.message || String(err);
  }

  const fallback = await fetchManifestFallbackRelease();
  return {
    releases: [fallback],
    source: 'manifest',
    fallbackReason,
  };
}

export async function resolveRemoteVersion(
  requestedVersion?: string,
  options: { includePrerelease?: boolean } = {}
): Promise<{ release: RemoteReleaseInfo; fallbackReason?: string }> {
  const target = requestedVersion ? assertValidVersion(requestedVersion, 'target version') : undefined;
  const { releases, fallbackReason } = await fetchRemoteReleases(options);

  if (!target) {
    return { release: releases[0], fallbackReason };
  }

  const exact = releases.find(r => r.version === target);
  if (exact) {
    return { release: exact, fallbackReason };
  }

  // Try raw manifest fallback explicitly if target matches main branch manifest
  if (!fallbackReason) {
    try {
      const manifestRel = await fetchManifestFallbackRelease();
      if (manifestRel.version === target) {
        return { release: manifestRel, fallbackReason: 'Matched raw manifest on main branch' };
      }
    } catch {
      // ignore
    }
  }

  const available = releases.map(r => r.version).slice(0, 8).join(', ');
  throw new Error(
    `Release v${target} was not found in ${getReleaseRepo()}.` +
    (available ? ` Available: ${available}` : '')
  );
}

// ============================================================================
// Safe Archive Extraction (.tar.gz via tar, .zip via fflate)
// ============================================================================

function ensureSafeArchiveEntry(entryPath: string): string {
  const norm = entryPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm || norm.includes('\0')) {
    throw new Error(`Unsafe archive entry path: '${entryPath}'`);
  }
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    throw new Error(`Archive contains absolute path entry: '${entryPath}'`);
  }
  const parts = norm.split('/').filter(Boolean);
  if (parts.some(p => p === '..')) {
    throw new Error(`Archive contains path traversal entry: '${entryPath}'`);
  }
  return norm;
}

export function extractArchiveSafely(archivePath: string, format: 'tar.gz' | 'zip', destDir: string): string {
  fs.mkdirSync(destDir, { recursive: true });

  if (format === 'tar.gz') {
    const listing = execFileSync('tar', ['-tzf', archivePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const entries = listing.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const entry of entries) {
      ensureSafeArchiveEntry(entry);
    }
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    const zipBytes = new Uint8Array(fs.readFileSync(archivePath));
    const files = unzipSync(zipBytes);
    const rootResolved = path.resolve(destDir);
    for (const [rawName, data] of Object.entries(files)) {
      const safeName = ensureSafeArchiveEntry(rawName);
      if (safeName.endsWith('/')) {
        fs.mkdirSync(path.join(destDir, safeName), { recursive: true });
        continue;
      }
      const target = path.resolve(destDir, safeName);
      if (!target.startsWith(rootResolved + path.sep)) {
        throw new Error(`Archive entry escapes destination: '${rawName}'`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(data));
      if (safeName.includes('/bin/') || safeName.endsWith('/install.sh')) {
        if (process.platform !== 'win32') {
          try { fs.chmodSync(target, 0o755); } catch {}
        }
      }
    }
  }

  // Return extracted top-level bundle folder if archive wraps contents in a single directory
  const topEntries = fs.readdirSync(destDir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
  if (topEntries.length === 1 && topEntries[0].isDirectory()) {
    return path.join(destDir, topEntries[0].name);
  }
  return destDir;
}

// ============================================================================
// Filesystem Store, Atomic Pointer Swap & Legacy Flat Migration
// ============================================================================

export function readStoreState(): VersionStoreState {
  const p = getStatePath();
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as VersionStoreState;
  } catch {
    return {};
  }
}

export function writeStoreState(state: VersionStoreState): void {
  const home = getTypeLangHome();
  fs.mkdirSync(home, { recursive: true });
  const p = getStatePath();
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

export function readInstallRecord(versionDir: string): InstallRecord | null {
  const p = path.join(versionDir, 'install.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as InstallRecord;
  } catch {
    return null;
  }
}

export function writeInstallRecord(versionDir: string, record: InstallRecord): void {
  fs.mkdirSync(versionDir, { recursive: true });
  const p = path.join(versionDir, 'install.json');
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

export function computeDirSizeBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        try { total += fs.statSync(full).size; } catch {}
      }
    }
  }
  return total;
}

export function getManagedActiveVersion(): string | null {
  const currentLink = getCurrentLinkPath();
  try {
    if (fs.existsSync(currentLink)) {
      const real = fs.realpathSync(currentLink);
      const versionsRoot = fs.existsSync(getVersionsDir()) ? fs.realpathSync(getVersionsDir()) : getVersionsDir();
      if (path.dirname(real) === versionsRoot) {
        const base = path.basename(real);
        if (normalizeVersion(base)) return normalizeVersion(base);
      }
    }
  } catch {
    // fall through to state.json
  }
  const state = readStoreState();
  if (state.activeVersion && normalizeVersion(state.activeVersion)) {
    return normalizeVersion(state.activeVersion);
  }
  return null;
}

export function isVersionInstalled(version: string): boolean {
  const norm = normalizeVersion(version);
  if (!norm) return false;
  const dir = path.join(getVersionsDir(), norm);
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
}

function detectVersionFromFlatInstall(homeDir: string): string {
  const cliPath = path.join(homeDir, 'lib', 'typelang.cjs');
  if (fs.existsSync(cliPath)) {
    try {
      const out = execFileSync(process.execPath, [cliPath, '--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      });
      const m = out.match(/Version:\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
      if (m && normalizeVersion(m[1])) return normalizeVersion(m[1])!;
    } catch {
      // ignore
    }
  }
  return normalizeVersion(TYPELANG_VERSION) || '0.0.0';
}

/**
 * Migrates a legacy pre-versioned flat install (`$TYPELANG_HOME/lib/typelang.cjs`)
 * into `$TYPELANG_HOME/versions/<version>/` so rollback stays possible.
 */
export function migrateFlatInstallIfNeeded(): string | null {
  const home = getTypeLangHome();
  const flatCli = path.join(home, 'lib', 'typelang.cjs');
  const currentLink = getCurrentLinkPath();
  if (!fs.existsSync(flatCli) || fs.existsSync(currentLink)) return null;

  const detected = detectVersionFromFlatInstall(home);
  const targetDir = path.join(getVersionsDir(), detected);
  fs.mkdirSync(targetDir, { recursive: true });

  const itemsToMove = ['bin', 'lib', 'runtime', 'selfhost', 'README.md'];
  for (const item of itemsToMove) {
    const src = path.join(home, item);
    const dst = path.join(targetDir, item);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.cpSync(src, dst, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    }
  }

  writeInstallRecord(targetDir, {
    version: detected,
    installedAt: new Date().toISOString(),
    source: 'migrated',
    artifacts: ['cli'],
    digests: {},
    platform: getHostPlatformId(),
  });
  switchToVersion(detected);
  return detected;
}

function replaceLinkAtomic(linkPath: string, targetPath: string, type: 'dir' | 'file'): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const tmpLink = `${linkPath}.tmp.${process.pid}.${Date.now()}`;
  const isWin = process.platform === 'win32';

  try {
    if (fs.existsSync(tmpLink)) {
      fs.rmSync(tmpLink, { recursive: true, force: true });
    }
    if (type === 'dir') {
      fs.symlinkSync(targetPath, tmpLink, isWin ? 'junction' : 'dir');
    } else {
      fs.symlinkSync(targetPath, tmpLink, 'file');
    }
    try {
      const existing = fs.lstatSync(linkPath);
      if (existing.isSymbolicLink() || existing.isFile()) {
        fs.unlinkSync(linkPath);
      } else if (existing.isDirectory()) {
        fs.rmSync(linkPath, { recursive: true, force: true });
      }
    } catch {
      // linkPath does not exist yet
    }
    fs.renameSync(tmpLink, linkPath);
  } catch (err) {
    try { fs.rmSync(tmpLink, { recursive: true, force: true }); } catch {}
    // Fallback on Windows when symlinks/junctions are disallowed
    if (isWin && type === 'dir') {
      try {
        if (fs.existsSync(linkPath)) fs.rmSync(linkPath, { recursive: true, force: true });
      } catch {}
      fs.cpSync(targetPath, linkPath, { recursive: true });
      return;
    }
    throw err;
  }
}

export function switchToVersion(version: string): {
  version: string;
  versionDir: string;
  nativeLinked: boolean;
  warnings: string[];
} {
  const norm = assertValidVersion(version);
  const versionDir = path.join(getVersionsDir(), norm);
  if (!fs.existsSync(versionDir) || !fs.statSync(versionDir).isDirectory()) {
    throw new Error(`TypeLang v${norm} is not installed locally. Run 'typelang upgrade ${norm}' or 'typelang use ${norm} --install'.`);
  }

  const warnings: string[] = [];
  const currentLink = getCurrentLinkPath();
  replaceLinkAtomic(currentLink, versionDir, 'dir');

  const binDir = getTypeLangBinDir();
  fs.mkdirSync(binDir, { recursive: true });

  const launcherNames = process.platform === 'win32'
    ? ['typelang.cmd', 'tlc.cmd']
    : ['typelang', 'tlc'];

  for (const name of launcherNames) {
    const src = path.join(currentLink, 'bin', name);
    const dst = path.join(binDir, name);
    if (fs.existsSync(src)) {
      if (process.platform === 'win32') {
        fs.copyFileSync(src, dst);
      } else {
        try { fs.chmodSync(path.join(versionDir, 'bin', name), 0o755); } catch {}
        replaceLinkAtomic(dst, src, 'file');
      }
    }
  }

  // Update optional typelang-native binary link
  const nativeBinSrc = path.join(versionDir, 'native', 'typelang-native');
  const nativeBinDst = path.join(binDir, 'typelang-native');
  let nativeLinked = false;
  if (fs.existsSync(nativeBinSrc)) {
    try { fs.chmodSync(nativeBinSrc, 0o755); } catch {}
    replaceLinkAtomic(nativeBinDst, path.join(currentLink, 'native', 'typelang-native'), 'file');
    nativeLinked = true;
  } else {
    try {
      const st = fs.lstatSync(nativeBinDst);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(nativeBinDst);
        warnings.push(`Removed typelang-native link (v${norm} does not have the native binary installed).`);
      }
    } catch {
      // not present
    }
  }

  const prev = readStoreState();
  writeStoreState({
    ...prev,
    activeVersion: norm,
    repo: getReleaseRepo(),
  });

  return { version: norm, versionDir, nativeLinked, warnings };
}

export function listInstalledVersions(pinnedVersion?: string | null): InstalledVersionEntry[] {
  const versionsDir = getVersionsDir();
  if (!fs.existsSync(versionsDir)) return [];

  const active = getManagedActiveVersion();
  const normPinned = pinnedVersion ? normalizeVersion(pinnedVersion) : null;
  const entries: InstalledVersionEntry[] = [];

  for (const dirent of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const norm = normalizeVersion(dirent.name);
    if (!norm) continue;
    const dir = path.join(versionsDir, dirent.name);
    const rec = readInstallRecord(dir);
    const artifacts = new Set<ArtifactId>(rec?.artifacts ?? []);
    if (fs.existsSync(path.join(dir, 'lib', 'typelang.cjs'))) artifacts.add('cli');
    if (fs.existsSync(path.join(dir, 'native', 'typelang-native'))) artifacts.add('native');
    if (fs.existsSync(path.join(dir, 'native', 'typelang-native-wasm-wasi.wasm'))) artifacts.add('wasm-wasi');
    if (fs.existsSync(path.join(dir, 'native', 'typelang-native-wasm-js.wasm'))) artifacts.add('wasm-js');

    entries.push({
      version: norm,
      dir,
      active: active === norm,
      pinned: normPinned === norm,
      artifacts: Array.from(artifacts),
      installedAt: rec?.installedAt,
      source: rec?.source,
      sizeBytes: computeDirSizeBytes(dir),
    });
  }

  entries.sort((a, b) => compareSemver(b.version, a.version));
  return entries;
}

export function removeVersion(
  version: string,
  options: { pinnedVersion?: string | null } = {}
): { version: string; reclaimedBytes: number; warnings: string[] } {
  const norm = assertValidVersion(version);
  const active = getManagedActiveVersion();
  if (active === norm) {
    throw new Error(
      `Cannot remove active version v${norm}. Switch to another version first with 'typelang use <version>'.`
    );
  }
  const versionDir = path.join(getVersionsDir(), norm);
  if (!fs.existsSync(versionDir)) {
    throw new Error(`TypeLang v${norm} is not installed.`);
  }
  const warnings: string[] = [];
  if (options.pinnedVersion && normalizeVersion(options.pinnedVersion) === norm) {
    warnings.push(`v${norm} is pinned by the current project.`);
  }
  const reclaimedBytes = computeDirSizeBytes(versionDir);
  fs.rmSync(versionDir, { recursive: true, force: true });
  return { version: norm, reclaimedBytes, warnings };
}

export function pruneVersions(
  keepCount: number = 1,
  options: { pinnedVersion?: string | null } = {}
): { removed: string[]; kept: string[]; reclaimedBytes: number; warnings: string[] } {
  const keep = Math.max(1, Math.floor(keepCount));
  const installed = listInstalledVersions(options.pinnedVersion);
  const active = getManagedActiveVersion();
  const warnings: string[] = [];

  const kept: string[] = [];
  const toRemove: InstalledVersionEntry[] = [];

  // Always keep active version first
  const activeEntry = installed.find(e => e.version === active);
  if (activeEntry) kept.push(activeEntry.version);

  for (const entry of installed) {
    if (entry.version === active) continue;
    if (kept.length < keep) {
      kept.push(entry.version);
    } else {
      toRemove.push(entry);
    }
  }

  let reclaimedBytes = 0;
  const removed: string[] = [];
  for (const entry of toRemove) {
    if (options.pinnedVersion && normalizeVersion(options.pinnedVersion) === entry.version) {
      warnings.push(`Removed v${entry.version}, which is pinned by the current project.`);
    }
    reclaimedBytes += entry.sizeBytes;
    fs.rmSync(entry.dir, { recursive: true, force: true });
    removed.push(entry.version);
  }

  return { removed, kept, reclaimedBytes, warnings };
}

// ============================================================================
// Additive Release Installer
// ============================================================================

export interface InstallReleaseOptions {
  artifacts: ArtifactId[];
  force?: boolean;
  noActivate?: boolean;
  onProgress?: (label: string, received: number, total?: number) => void;
}

export interface InstallReleaseResult {
  version: string;
  versionDir: string;
  source: 'github-release' | 'manifest';
  installedArtifacts: ArtifactId[];
  downloadedArtifacts: ArtifactId[];
  skippedArtifacts: ArtifactId[];
  activated: boolean;
  migratedFrom?: string | null;
  warnings: string[];
}

export async function installReleaseVersion(
  release: RemoteReleaseInfo,
  options: InstallReleaseOptions
): Promise<InstallReleaseResult> {
  const norm = assertValidVersion(release.version);
  const migratedFrom = migrateFlatInstallIfNeeded();
  const versionDir = path.join(getVersionsDir(), norm);
  const existingRec = readInstallRecord(versionDir);
  const existingArtifacts = new Set<ArtifactId>(existingRec?.artifacts ?? []);
  if (fs.existsSync(path.join(versionDir, 'lib', 'typelang.cjs'))) existingArtifacts.add('cli');
  if (fs.existsSync(path.join(versionDir, 'native', 'typelang-native'))) existingArtifacts.add('native');
  if (fs.existsSync(path.join(versionDir, 'native', 'typelang-native-wasm-wasi.wasm'))) existingArtifacts.add('wasm-wasi');
  if (fs.existsSync(path.join(versionDir, 'native', 'typelang-native-wasm-js.wasm'))) existingArtifacts.add('wasm-js');

  const requested = Array.from(new Set<ArtifactId>(options.artifacts));
  const downloadedArtifacts: ArtifactId[] = [];
  const skippedArtifacts: ArtifactId[] = [];
  const warnings: string[] = [];
  const digests: Partial<Record<string, string>> = { ...(existingRec?.digests ?? {}) };

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `typelang-upgrade-${norm}-`));
  try {
    for (const artId of requested) {
      if (!options.force && existingArtifacts.has(artId)) {
        skippedArtifacts.push(artId);
        continue;
      }

      const asset = artId === 'cli'
        ? release.platformAssets[getHostPlatformId()] || release.assets.cli
        : release.assets[artId];

      if (!asset) {
        if (artId === 'cli') {
          throw new Error(
            `Release v${norm} does not contain a Compiler CLI bundle for platform '${getHostPlatformId()}'.`
          );
        }
        warnings.push(`Artifact '${artId}' is not available in release v${norm}; skipped.`);
        continue;
      }

      const dlPath = path.join(stageDir, asset.filename);
      const { sha256 } = await downloadToFile(asset.url, dlPath, {
        expectedSha256: asset.sha256,
        onProgress: options.onProgress
          ? (rec, tot) => options.onProgress!(asset.filename, rec, tot)
          : undefined,
      });
      digests[artId] = sha256;

      if (artId === 'cli') {
        const extractRoot = path.join(stageDir, 'extract-cli');
        const extractedDir = extractArchiveSafely(
          dlPath,
          asset.format === 'zip' ? 'zip' : 'tar.gz',
          extractRoot
        );
        fs.mkdirSync(versionDir, { recursive: true });
        for (const item of ['bin', 'lib', 'runtime', 'selfhost', 'README.md']) {
          const src = path.join(extractedDir, item);
          if (!fs.existsSync(src)) continue;
          const dst = path.join(versionDir, item);
          if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
          fs.cpSync(src, dst, { recursive: true });
        }
        if (process.platform !== 'win32') {
          for (const exe of ['typelang', 'tlc']) {
            const p = path.join(versionDir, 'bin', exe);
            if (fs.existsSync(p)) try { fs.chmodSync(p, 0o755); } catch {}
          }
        }
        existingArtifacts.add('cli');
        downloadedArtifacts.push('cli');
      } else {
        const nativeDir = path.join(versionDir, 'native');
        fs.mkdirSync(nativeDir, { recursive: true });

        if (artId === 'native') {
          const dst = path.join(nativeDir, 'typelang-native');
          fs.copyFileSync(dlPath, dst);
          if (process.platform !== 'win32') try { fs.chmodSync(dst, 0o755); } catch {}
          existingArtifacts.add('native');
          downloadedArtifacts.push('native');
        } else if (artId === 'wasm-wasi') {
          const dst = path.join(nativeDir, 'typelang-native-wasm-wasi.wasm');
          fs.copyFileSync(dlPath, dst);
          existingArtifacts.add('wasm-wasi');
          downloadedArtifacts.push('wasm-wasi');
        } else if (artId === 'wasm-js') {
          const dst = path.join(nativeDir, 'typelang-native-wasm-js.wasm');
          fs.copyFileSync(dlPath, dst);
          if (asset.loaderUrl && asset.loaderFilename) {
            const loaderTmp = path.join(stageDir, asset.loaderFilename);
            const loaderRes = await downloadToFile(asset.loaderUrl, loaderTmp, {
              expectedSha256: asset.loaderSha256,
              onProgress: options.onProgress
                ? (rec, tot) => options.onProgress!(asset.loaderFilename!, rec, tot)
                : undefined,
            });
            fs.copyFileSync(loaderTmp, path.join(nativeDir, 'typelang-native-wasm-js.mjs'));
            digests['wasm-js-loader'] = loaderRes.sha256;
          }
          existingArtifacts.add('wasm-js');
          downloadedArtifacts.push('wasm-js');
        }
      }
    }

    if (fs.existsSync(versionDir)) {
      writeInstallRecord(versionDir, {
        version: norm,
        installedAt: new Date().toISOString(),
        source: release.source,
        artifacts: Array.from(existingArtifacts),
        digests,
        platform: getHostPlatformId(),
      });
    }

    let activated = false;
    if (!options.noActivate && fs.existsSync(versionDir)) {
      const sw = switchToVersion(norm);
      warnings.push(...sw.warnings);
      activated = true;
    }

    const prevState = readStoreState();
    writeStoreState({
      ...prevState,
      lastCheckedAt: new Date().toISOString(),
      repo: getReleaseRepo(),
    });

    return {
      version: norm,
      versionDir,
      source: release.source,
      installedArtifacts: Array.from(existingArtifacts),
      downloadedArtifacts,
      skippedArtifacts,
      activated,
      migratedFrom,
      warnings,
    };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
  }
}

// ============================================================================
// Project Version Pinning (.typelang-version & Manifest `typelang` Field)
// ============================================================================

export function parseDotfileVersion(rawText: string): { rawValue: string; version: string | null; error?: string } {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const firstMeaningful = lines
    .map(l => l.trim())
    .find(l => l.length > 0 && !l.startsWith('#'));

  if (!firstMeaningful) {
    return { rawValue: '', version: null, error: 'File is empty.' };
  }
  const normalized = normalizeVersion(firstMeaningful);
  if (!normalized) {
    return {
      rawValue: firstMeaningful,
      version: null,
      error: `Invalid version '${firstMeaningful}' (expected semver like 0.7.0).`,
    };
  }
  return { rawValue: firstMeaningful, version: normalized };
}

export function resolveProjectPin(startDir: string): ProjectPinResult {
  let dotfile: ProjectPinSource | null = null;
  let manifest: ProjectPinSource | null = null;

  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 64; depth++) {
    // Check .typelang-version in current directory
    if (!dotfile) {
      const dotPath = path.join(cur, TYPELANG_VERSION_FILENAME);
      if (fs.existsSync(dotPath) && fs.statSync(dotPath).isFile()) {
        try {
          const parsed = parseDotfileVersion(fs.readFileSync(dotPath, 'utf8'));
          dotfile = {
            kind: 'dotfile',
            filePath: dotPath,
            rawValue: parsed.rawValue,
            version: parsed.version,
            error: parsed.error,
          };
        } catch (err: any) {
          dotfile = {
            kind: 'dotfile',
            filePath: dotPath,
            rawValue: '',
            version: null,
            error: err?.message || String(err),
          };
        }
      }
    }

    // Check manifest files in current directory
    if (!manifest) {
      for (const fname of MANIFEST_FILENAMES) {
        const mPath = path.join(cur, fname);
        if (!fs.existsSync(mPath) || !fs.statSync(mPath).isFile()) continue;
        try {
          const host = new NodeSystemHost(fs, path);
          const loaded = findManifestInHost(host, cur);
          if (loaded && loaded.filePath === mPath && loaded.manifest.typelang) {
            const rawVal = loaded.manifest.typelang;
            const norm = normalizeVersion(rawVal);
            manifest = {
              kind: 'manifest',
              filePath: mPath,
              rawValue: rawVal,
              version: norm,
              error: norm ? undefined : `Invalid "typelang" version '${rawVal}' (expected semver like 0.7.0).`,
            };
          }
        } catch {
          // ignore unreadable/invalid manifests here
        }
        break;
      }
    }

    if (dotfile && manifest) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  // Dotfile always takes precedence over manifest
  const active = dotfile || manifest;
  let conflict = false;
  let warning: string | undefined;

  if (dotfile?.error) {
    warning = `Invalid pin in ${path.basename(dotfile.filePath)}: ${dotfile.error}`;
  } else if (manifest?.error && !dotfile) {
    warning = `Invalid pin in ${path.basename(manifest.filePath)}: ${manifest.error}`;
  } else if (dotfile?.version && manifest?.version && dotfile.version !== manifest.version) {
    conflict = true;
    warning =
      `Version pin conflict: ${path.basename(dotfile.filePath)} pins v${dotfile.version}, ` +
      `but ${path.basename(manifest.filePath)} pins v${manifest.version}. ` +
      `Using .typelang-version (v${dotfile.version}).`;
  }

  return { active, dotfile, manifest, conflict, warning };
}

export function pinProjectVersion(
  cwd: string,
  version: string,
  mode: 'auto' | 'dotfile' | 'manifest' = 'auto'
): { filePath: string; kind: 'dotfile' | 'manifest'; version: string } {
  const norm = assertValidVersion(version, 'pin version');
  const host = new NodeSystemHost(fs, path);
  const existingManifest = findManifestInHost(host, cwd);

  if (mode === 'dotfile' || (mode === 'auto' && !existingManifest)) {
    const dotPath = path.join(path.resolve(cwd), TYPELANG_VERSION_FILENAME);
    fs.writeFileSync(dotPath, `${norm}\n`, 'utf8');
    return { filePath: dotPath, kind: 'dotfile', version: norm };
  }

  if (!existingManifest) {
    throw new Error(
      `No project manifest (${MANIFEST_FILENAMES.join(', ')}) found from ${cwd}. ` +
      `Run 'typelang init' or pass '--dotfile' to write ${TYPELANG_VERSION_FILENAME}.`
    );
  }

  const format: ManifestFormat = existingManifest.format;
  const updatedText = upsertTypeLangVersionInManifestText(existingManifest.rawText, format, norm);
  fs.writeFileSync(existingManifest.filePath, updatedText, 'utf8');
  return { filePath: existingManifest.filePath, kind: 'manifest', version: norm };
}

export function checkProjectVersionMismatch(
  cwd: string,
  runningVersion: string = TYPELANG_VERSION
): PinMismatchCheckResult {
  const pin = resolveProjectPin(cwd);
  const strict = process.env.TYPELANG_STRICT_VERSION === '1' || process.env.TYPELANG_STRICT_VERSION === 'true';
  const suppressed = process.env.TYPELANG_NO_VERSION_WARN === '1' || process.env.TYPELANG_NO_VERSION_WARN === 'true';
  const normRunning = normalizeVersion(runningVersion) || runningVersion;

  if (!pin.active) {
    return { pin, runningVersion: normRunning, mismatch: false, strict, suppressed, installedLocally: false };
  }

  if (!pin.active.version) {
    return {
      pin,
      runningVersion: normRunning,
      mismatch: false,
      strict,
      suppressed,
      installedLocally: false,
      message: pin.warning,
    };
  }

  const target = pin.active.version;
  const mismatch = normRunning !== target;
  const installedLocally = isVersionInstalled(target);
  const relSource = path.relative(cwd, pin.active.filePath) || path.basename(pin.active.filePath);

  if (!mismatch) {
    return {
      pin,
      runningVersion: normRunning,
      mismatch: false,
      strict,
      suppressed,
      installedLocally,
      message: pin.conflict ? pin.warning : undefined,
    };
  }

  const fixCommand = installedLocally
    ? `typelang use ${target}`
    : `typelang use ${target} --install`;

  const lines = [
    `Project requires TypeLang v${target} (from ${relSource}), but running v${normRunning}.`,
    `Run '${fixCommand}' to switch${installedLocally ? '' : ' & install'}.`,
  ];
  if (pin.conflict && pin.warning) {
    lines.push(pin.warning);
  }

  return {
    pin,
    runningVersion: normRunning,
    mismatch: true,
    strict,
    suppressed,
    installedLocally,
    fixCommand,
    message: lines.join(' '),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// Unified Version Catalog (Remote Releases + Locally Cached / Installed)
// ============================================================================

export interface VersionCatalogEntry {
  version: string;
  tag: string;
  source: 'github-release' | 'manifest' | 'local';
  isLatest: boolean;
  isActive: boolean;
  isInstalled: boolean;
  isPinned: boolean;
  prerelease: boolean;
  relationToActive: 'upgrade' | 'current' | 'downgrade';
  publishedAt?: string;
  installedAt?: string;
  notes?: string;
  availableArtifacts: ArtifactId[];
  installedArtifacts: ArtifactId[];
  cliSizeBytes?: number;
  release?: RemoteReleaseInfo;
}

export interface VersionCatalogResult {
  entries: VersionCatalogEntry[];
  activeVersion: string;
  pinnedVersion: string | null;
  remoteSource?: 'github-release' | 'manifest';
  fallbackReason?: string;
  remoteError?: string;
}

export async function buildVersionCatalog(
  cwd: string,
  options: { includePrerelease?: boolean; offlineFallback?: boolean } = {}
): Promise<VersionCatalogResult> {
  const activeVersion = getManagedActiveVersion() || TYPELANG_VERSION;
  const projectPin = resolveProjectPin(cwd);
  const pinnedVersion = projectPin.active?.version ?? null;
  const installedList = listInstalledVersions(pinnedVersion);
  const installedMap = new Map<string, InstalledVersionEntry>(
    installedList.map(v => [v.version, v])
  );

  let remoteReleases: RemoteReleaseInfo[] = [];
  let remoteSource: 'github-release' | 'manifest' | undefined;
  let fallbackReason: string | undefined;
  let remoteError: string | undefined;

  try {
    const res = await fetchRemoteReleases({
      includePrerelease: options.includePrerelease,
      skipManifestEnrichment: true,
    });
    remoteReleases = res.releases;
    remoteSource = res.source;
    fallbackReason = res.fallbackReason;
  } catch (err: any) {
    if (!options.offlineFallback || installedList.length === 0) {
      throw err;
    }
    remoteError = err?.message || String(err);
  }

  // Pick the newest non-prerelease remote release (or top release) as [latest]
  const latestRemote =
    remoteReleases.find(r => !r.prerelease) ||
    remoteReleases[0] ||
    null;

  const entries: VersionCatalogEntry[] = [];
  const seen = new Set<string>();

  for (const rel of remoteReleases) {
    seen.add(rel.version);
    const local = installedMap.get(rel.version);
    const cmp = compareSemver(rel.version, activeVersion);
    entries.push({
      version: rel.version,
      tag: rel.tag,
      source: rel.source,
      isLatest: latestRemote ? rel.version === latestRemote.version : false,
      isActive: rel.version === activeVersion,
      isInstalled: Boolean(local),
      isPinned: pinnedVersion === rel.version,
      prerelease: Boolean(rel.prerelease),
      relationToActive: cmp > 0 ? 'upgrade' : cmp === 0 ? 'current' : 'downgrade',
      publishedAt: rel.publishedAt,
      installedAt: local?.installedAt,
      notes: rel.notes,
      availableArtifacts: Object.keys(rel.assets) as ArtifactId[],
      installedArtifacts: local?.artifacts ?? [],
      cliSizeBytes: rel.assets.cli?.sizeBytes,
      release: rel,
    });
  }

  // Append locally installed / migrated versions not present in the remote release list
  for (const local of installedList) {
    if (seen.has(local.version)) continue;
    const cmp = compareSemver(local.version, activeVersion);
    entries.push({
      version: local.version,
      tag: `v${local.version}`,
      source: 'local',
      isLatest: false,
      isActive: local.version === activeVersion || local.active,
      isInstalled: true,
      isPinned: pinnedVersion === local.version,
      prerelease: local.version.includes('-'),
      relationToActive: cmp > 0 ? 'upgrade' : cmp === 0 ? 'current' : 'downgrade',
      installedAt: local.installedAt,
      availableArtifacts: local.artifacts,
      installedArtifacts: local.artifacts,
      cliSizeBytes: local.sizeBytes,
    });
  }

  entries.sort((a, b) => compareSemver(b.version, a.version));

  return {
    entries,
    activeVersion,
    pinnedVersion,
    remoteSource,
    fallbackReason,
    remoteError,
  };
}

