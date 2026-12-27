// ============================================================================
// TypeLang CLI Shared Project Resolution & Multi-File Compilation Helper
// ============================================================================

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { Diagnostic } from '../lang/types';
import { Program } from '../lang/ast';
import { NodeSystemHost, ProjectWorkspace, CompiledFileRecord } from '../lang/workspace';
import { compileAndBundleWorkspace } from '../lang/bundler';
import { findManifestInHost, ManifestLoadResult } from '../lang/manifest';
import {
  INCREMENTAL_CACHE_FILENAME,
  createCacheSnapshot,
  parseCacheSnapshot,
  isSnapshotProjectFresh,
  collectSnapshotDiagnostics,
  IncrementalCacheSnapshot,
} from '../lang/incremental_cache';
import { MANIFEST_FILENAMES, LOCKFILE_FILENAME } from '../lang/manifest';
import { printDiagnostics, icons } from './terminal';

export interface CliResolvedEntry {
  entryPath: string;
  manifestResult: ManifestLoadResult | null;
}

export interface CompileCliProjectOptions {
  workspace?: ProjectWorkspace;
  useCache?: boolean;
  changedPath?: string | null;
}

export interface CliFastCheckHit {
  entryPath: string;
  manifestResult: ManifestLoadResult | null;
  host: NodeSystemHost;
  diagnostics: Diagnostic[];
  filesChecked: number;
  fromCache: true;
}

export interface CliCompiledProject {
  entryPath: string;
  manifestResult: ManifestLoadResult | null;
  workspace: ProjectWorkspace;
  host: NodeSystemHost;
  linkedProgram: Program | null;
  diagnostics: Diagnostic[];
  records: CompiledFileRecord[];
  cachePath: string;
}

const MANIFEST_FILE_SET = new Set<string>([...MANIFEST_FILENAMES, LOCKFILE_FILENAME]);

function getCliCachePath(rootDir: string): string {
  return path.join(rootDir, '.cache', INCREMENTAL_CACHE_FILENAME);
}

function loadCliCacheSnapshot(cachePath: string): IncrementalCacheSnapshot | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, 'utf8');
    return parseCacheSnapshot(raw);
  } catch {
    return null;
  }
}

function saveCliCacheSnapshot(cachePath: string, snapshot: IncrementalCacheSnapshot): void {
  try {
    const dir = path.dirname(cachePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot), 'utf8');
    fs.renameSync(tmpPath, cachePath);
  } catch {
    // Non-fatal: cache write errors (e.g., read-only directory) must not break compilation
  }
}

/**
 * Resolves the entrypoint file from an explicit CLI argument or the nearest manifest (`typelang.toml` / `typelang.jsonc` / `typelang.json`).
 */
export function resolveCliEntry(cwd: string, fileArg?: string): CliResolvedEntry {
  const host = new NodeSystemHost();

  if (fileArg) {
    const resolvedPath = path.resolve(cwd, fileArg);
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`File not found: ${fileArg}`);
    }
    const manifestResult = findManifestInHost(host, path.dirname(resolvedPath));
    return { entryPath: resolvedPath, manifestResult };
  }

  const manifestResult = findManifestInHost(host, cwd);
  if (!manifestResult) {
    throw new Error('No input file specified and no typelang.toml / typelang.jsonc / typelang.json found in this directory or parent directories.');
  }

  const candidates = [
    manifestResult.manifest.entry,
    'src/main.tl',
    'main.tl',
    'index.tl',
  ].filter((x): x is string => Boolean(x));

  for (const rel of candidates) {
    const full = path.resolve(manifestResult.rootDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return { entryPath: full, manifestResult };
    }
  }

  throw new Error(
    `Could not locate entrypoint '${manifestResult.manifest.entry || 'src/main.tl'}' declared by ${manifestResult.filename}.`
  );
}

/**
 * Fast-path check that validates the persistent disk cache snapshot against the current
 * compiler version, manifest/lockfile hash, and SHA-256 hashes of all tracked files.
 */
export function tryFastCheckFromDiskCache(cwd: string, fileArg?: string): CliFastCheckHit | null {
  const { entryPath, manifestResult } = resolveCliEntry(cwd, fileArg);
  const rootDir = manifestResult?.rootDir || path.dirname(entryPath);
  const cachePath = getCliCachePath(rootDir);
  const snapshot = loadCliCacheSnapshot(cachePath);
  if (!snapshot) return null;

  const host = new NodeSystemHost();
  if (!isSnapshotProjectFresh(snapshot, host, entryPath, rootDir)) {
    return null;
  }

  return {
    entryPath,
    manifestResult,
    host,
    diagnostics: collectSnapshotDiagnostics(snapshot),
    filesChecked: Object.keys(snapshot.files).length || 1,
    fromCache: true,
  };
}

/**
 * Runs multi-file type checking, cycle checks, strict privacy checks,
 * and topological AST bundling starting at `entryPath`.
 */
export function compileCliProject(
  cwd: string,
  fileArg?: string,
  options?: CompileCliProjectOptions
): CliCompiledProject {
  const { entryPath, manifestResult } = resolveCliEntry(cwd, fileArg);
  const rootDir = manifestResult?.rootDir || path.dirname(entryPath);
  const cachePath = getCliCachePath(rootDir);
  const useCache = options?.useCache !== false;

  const workspace = options?.workspace ?? new ProjectWorkspace(new NodeSystemHost());
  const host = workspace.getHost() as NodeSystemHost;

  if (options?.workspace) {
    const manifestChanged = workspace.syncManifestHash(rootDir);
    if (!manifestChanged && options.changedPath) {
      const baseName = path.basename(options.changedPath);
      if (MANIFEST_FILE_SET.has(baseName)) {
        workspace.clearCache();
      } else {
        workspace.invalidateIfChanged(path.resolve(cwd, options.changedPath));
      }
    } else if (!manifestChanged) {
      // Check all previously cached records by content hash so untouched modules stay cached
      for (const rec of workspace.getAllFileRecords()) {
        workspace.invalidateIfChanged(rec.filePath);
      }
    }
  } else {
    workspace.syncManifestHash(rootDir);
  }

  const bundled = compileAndBundleWorkspace(workspace, entryPath);

  if (useCache) {
    const snapshot = createCacheSnapshot(workspace, entryPath, rootDir);
    saveCliCacheSnapshot(cachePath, snapshot);
  }

  return {
    entryPath,
    manifestResult,
    workspace,
    host,
    linkedProgram: bundled.linkedProgram,
    diagnostics: bundled.diagnostics,
    records: bundled.records,
    cachePath,
  };
}

/**
 * Prints diagnostics grouped by originating source file so Ariadne highlights the exact source file and line.
 */
export function printWorkspaceDiagnostics(
  diagnostics: Diagnostic[],
  host: NodeSystemHost,
  cwd: string,
  fallbackFile?: string
): void {
  const byFile = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const file = d.file || fallbackFile || 'main.tl';
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file)!.push(d);
  }

  for (const [file, list] of byFile.entries()) {
    const relName = file.startsWith('/') ? (path.relative(cwd, file) || path.basename(file)) : file;
    const sourceCode = host.readFile(file) ?? '';
    printDiagnostics(list, sourceCode, relName);
  }
}

export function logResolutionError(err: any): number {
  console.error(chalk.red(`${icons.error} ${err?.message || String(err)}`));
  return 1;
}
