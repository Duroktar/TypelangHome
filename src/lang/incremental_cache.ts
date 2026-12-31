// ============================================================================
// TypeLang Incremental Compilation Cache Snapshot (Isomorphic, Zero Node Imports)
// Shared by Node CLI (.cache/typelang-incremental.json) and Browser IDE (localStorage).
// Stores deterministic hashes, dependency edges, and diagnostics safely as JSON
// while keeping full cyclic TypeEnv graphs strictly in memory.
// ============================================================================

import { Diagnostic } from './types';
import { sha256Text } from './sha256';
import { computeModuleInterfaceHash } from './incremental';
import { TYPELANG_VERSION } from './version';
import { MANIFEST_FILENAMES, LOCKFILE_FILENAME } from './manifest';
import type { ProjectWorkspace, SystemHost } from './workspace';

export const INCREMENTAL_CACHE_SCHEMA_VERSION = 2;
export const INCREMENTAL_CACHE_FILENAME = 'typelang-incremental.json';

export interface CachedFileEntry {
  contentHash: string;
  interfaceHash: string;
  dependencyPaths: string[];
  depInterfaceHashes: Record<string, string>;
  diagnostics: Diagnostic[];
  exportedNames: string[];
  hasErrors: boolean;
}

export interface IncrementalCacheSnapshot {
  schemaVersion: number;
  compilerVersion: string;
  manifestHash: string;
  entryFilePath: string;
  savedAt: string;
  files: Record<string, CachedFileEntry>;
}

/**
 * Computes a deterministic SHA-256 fingerprint covering manifest and lockfile contents
 * in `rootDir`. Returns the hash of empty string when no manifest files are present.
 */
export function computeProjectManifestHash(host: SystemHost, rootDir: string): string {
  const names = [...MANIFEST_FILENAMES, LOCKFILE_FILENAME];
  let canonical = '';
  for (const name of names) {
    const full = host.resolvePath(rootDir, name);
    if (host.fileExists(full)) {
      const content = host.readFile(full) ?? '';
      canonical += `${name}\0${content}\0`;
    }
  }
  return sha256Text(canonical);
}

/**
 * Exports a JSON-safe v2 snapshot of all currently compiled records in `workspace`.
 */
export function createCacheSnapshot(
  workspace: ProjectWorkspace,
  entryFilePath: string,
  rootDir: string
): IncrementalCacheSnapshot {
  const host = workspace.getHost();
  const normalizedEntry = host.resolvePath(entryFilePath, '.');
  const manifestHash = computeProjectManifestHash(host, rootDir);

  const diagsByFile = new Map<string, Diagnostic[]>();
  for (const d of workspace.diagnostics) {
    const file = d.file ? host.resolvePath(d.file, '.') : normalizedEntry;
    let bucket = diagsByFile.get(file);
    if (!bucket) {
      bucket = [];
      diagsByFile.set(file, bucket);
    }
    bucket.push(d);
  }

  const files: Record<string, CachedFileEntry> = {};
  for (const rec of workspace.getAllFileRecords()) {
    const normPath = host.resolvePath(rec.filePath, '.');
    const source = host.readFile(normPath);
    const contentHash = rec.contentHash || (source !== null ? sha256Text(source) : '');
    if (!contentHash) continue;

    const interfaceHash =
      rec.interfaceHash || computeModuleInterfaceHash(rec.exportedEnv, rec.unwrappedModuleName);
    const depInterfaceHashes: Record<string, string> = {};
    if (rec.depInterfaceHashes) {
      for (const [depPath, depHash] of Object.entries(rec.depInterfaceHashes)) {
        depInterfaceHashes[host.resolvePath(depPath, '.')] = depHash;
      }
    }

    const fileDiags = diagsByFile.get(normPath) || [];
    files[normPath] = {
      contentHash,
      interfaceHash,
      dependencyPaths: rec.dependencies.map(d => host.resolvePath(d.targetFilePath, '.')),
      depInterfaceHashes,
      diagnostics: fileDiags,
      exportedNames: Array.from(rec.exportedEnv.exports).sort(),
      hasErrors: fileDiags.some(d => d.severity === 'error'),
    };
  }

  return {
    schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
    compilerVersion: TYPELANG_VERSION,
    manifestHash,
    entryFilePath: normalizedEntry,
    savedAt: new Date().toISOString(),
    files,
  };
}

function isValidCachedFileEntry(entry: unknown): entry is CachedFileEntry {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const e = entry as Partial<CachedFileEntry>;
  if (typeof e.contentHash !== 'string' || !e.contentHash) return false;
  if (typeof e.interfaceHash !== 'string' || !e.interfaceHash) return false;
  if (!Array.isArray(e.dependencyPaths)) return false;
  if (!e.depInterfaceHashes || typeof e.depInterfaceHashes !== 'object' || Array.isArray(e.depInterfaceHashes)) {
    return false;
  }
  if (!Array.isArray(e.diagnostics)) return false;
  if (!Array.isArray(e.exportedNames)) return false;
  if (typeof e.hasErrors !== 'boolean') return false;
  return true;
}

/**
 * Parses and validates an untrusted JSON cache snapshot string.
 * Returns null if corrupt, schema v1/incompatible, or created by a different compiler version.
 */
export function parseCacheSnapshot(raw: string): IncrementalCacheSnapshot | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Partial<IncrementalCacheSnapshot>;
    if (obj.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION) return null;
    if (obj.compilerVersion !== TYPELANG_VERSION) return null;
    if (typeof obj.manifestHash !== 'string' || typeof obj.entryFilePath !== 'string') return null;
    if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) return null;
    for (const entry of Object.values(obj.files)) {
      if (!isValidCachedFileEntry(entry)) return null;
    }
    return obj as IncrementalCacheSnapshot;
  } catch {
    return null;
  }
}

/**
 * Returns true iff `snapshot` matches the current schema v2, compiler version, manifest/lockfile hash,
 * entry file, exact SHA-256 content hash of every tracked file, and consistent dependency interface hashes.
 */
export function isSnapshotProjectFresh(
  snapshot: IncrementalCacheSnapshot | null,
  host: SystemHost,
  entryFilePath: string,
  rootDir: string
): boolean {
  if (!snapshot) return false;
  if (snapshot.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION) return false;
  if (snapshot.compilerVersion !== TYPELANG_VERSION) return false;

  const normalizedEntry = host.resolvePath(entryFilePath, '.');
  if (snapshot.entryFilePath !== normalizedEntry) return false;

  const currentManifestHash = computeProjectManifestHash(host, rootDir);
  if (snapshot.manifestHash !== currentManifestHash) return false;

  const entries = Object.entries(snapshot.files);
  if (entries.length === 0 || !snapshot.files[normalizedEntry]) return false;

  for (const [filePath, meta] of entries) {
    if (!isValidCachedFileEntry(meta)) return false;
    const content = host.readFile(filePath);
    if (content === null) return false;
    if (sha256Text(content) !== meta.contentHash) return false;
    for (const [depPath, expectedIfaceHash] of Object.entries(meta.depInterfaceHashes)) {
      const depMeta = snapshot.files[depPath];
      if (!depMeta || depMeta.interfaceHash !== expectedIfaceHash) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Flattens all cached diagnostics across files in a verified fresh snapshot.
 */
export function collectSnapshotDiagnostics(snapshot: IncrementalCacheSnapshot): Diagnostic[] {
  const result: Diagnostic[] = [];
  for (const entry of Object.values(snapshot.files)) {
    for (const d of entry.diagnostics) {
      result.push(d);
    }
  }
  return result;
}
