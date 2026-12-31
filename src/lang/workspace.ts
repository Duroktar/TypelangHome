import { Lexer } from './lexer';
import { Parser } from './parser';
import { Program } from './ast';
import { TypeChecker, TypeEnv, createInitialEnv, ScopeSymbol } from './checker';
import { Diagnostic } from './types';
import { sha256Text } from './sha256';
import {
  CheckerCacheStats,
  DeclarationCacheTable,
  computeModuleInterfaceHash,
} from './incremental';
import {
  ManifestFormat,
  TypeLangManifest,
  TypeLangLockfile,
  ManifestLoadResult,
  MANIFEST_FILENAMES,
  LOCKFILE_FILENAME,
  findManifestInHost,
  parseLockfile,
  expandPathAlias,
  looksLikeGitSpecifier,
  parseGitDependencySpec,
  validateSafeSubdir,
} from './manifest';

/**
 * Interface representing the host system (Node.js, VS Code extension, or Browser).
 * Plugs the TypeLang compiler into any local or virtual environment without Node-only imports in core modules.
 */
export interface SystemHost {
  /** Read file contents as string */
  readFile(path: string): string | null;
  /** Check if a file exists */
  fileExists(path: string): boolean;
  /** Resolve a path segment relative to a base path */
  resolvePath(basePath: string, relativePath: string): string;
  /** Get the directory name of a path */
  dirname(path: string): string;
  /** Optional directory check */
  isDirectory?(path: string): boolean;
  /** Optional recursive file enumeration under dirPath (browser VFS & Node host) */
  listFiles?(dirPath: string): string[];
  /** Optional global git cache root directory (Node host only; null/undefined in browser) */
  getGlobalCacheDir?(): string | null;
  /** Optional SHA-256 directory integrity verification hook (Node host only) */
  verifyIntegrity?(dirPath: string, expectedIntegrity: string): { ok: boolean; actual?: string; reason?: string };
}

export interface ResolvedImportEdge {
  specifierKey: string;
  modulePath: string[];
  targetFilePath: string;
  remainingSubmoduleSegments: string[];
  unwrappedModuleName?: string;
}

export interface ResolvedModuleOutcome {
  env: TypeEnv | null;
  error?: string;
  targetFilePath?: string;
  remainingSubmoduleSegments?: string[];
}

export interface PackageContext {
  rootDir: string;
  manifestResult?: ManifestLoadResult;
  manifest?: TypeLangManifest;
  lockfile?: TypeLangLockfile;
  vendorDir?: string;
}

export interface WorkspaceCacheStats {
  hits: number;
  misses: number;
  invalidated: number;
  fullClears: number;
  earlyCutoffs: number;
  declCacheHits: number;
  declCacheMisses: number;
  bulkFallbacks: number;
}

export interface CompiledFileRecord {
  filePath: string;
  contentHash?: string;
  interfaceHash?: string;
  depInterfaceHashes?: Record<string, string>;
  declCache?: DeclarationCacheTable;
  hadErrors?: boolean;
  ast: Program;
  checker: TypeChecker;
  env: TypeEnv;
  exportedEnv: TypeEnv;
  unwrappedModuleName?: string;
  dependencies: ResolvedImportEdge[];
  packageContext: PackageContext | null;
}

interface PendingEditedFile {
  contentHash?: string;
  interfaceHash: string;
  unwrappedModuleName?: string;
  declCache?: DeclarationCacheTable;
  hadErrors: boolean;
}

/**
 * ProjectWorkspace handles multi-file compilation, manifest discovery, path aliases,
 * locked Git dependency resolution (global cache & vendor/), cycle diagnostics,
 * per-file strict export privacy, and cross-file metadata caching.
 */
export class ProjectWorkspace {
  private host: SystemHost;
  private moduleCache = new Map<string, TypeEnv>();
  private fileAstCache = new Map<string, Program>();
  private fileRecords = new Map<string, CompiledFileRecord>();
  private reverseDependencies = new Map<string, Set<string>>();
  private pendingEditedFiles = new Map<string, PendingEditedFile>();
  private manifestHash: string | null = null;
  private cacheStats: WorkspaceCacheStats = {
    hits: 0,
    misses: 0,
    invalidated: 0,
    fullClears: 0,
    earlyCutoffs: 0,
    declCacheHits: 0,
    declCacheMisses: 0,
    bulkFallbacks: 0,
  };
  private compilationStack: string[] = [];
  private currentlyCompiling = new Set<string>();
  private rootPackageContext: PackageContext | null = null;
  public diagnostics: Diagnostic[] = [];

  constructor(host: SystemHost) {
    this.host = host;
  }

  public getHost(): SystemHost {
    return this.host;
  }

  public getCacheStats(): WorkspaceCacheStats {
    return { ...this.cacheStats };
  }

  public resetCacheStats(): void {
    this.cacheStats = {
      hits: 0,
      misses: 0,
      invalidated: 0,
      fullClears: 0,
      earlyCutoffs: 0,
      declCacheHits: 0,
      declCacheMisses: 0,
      bulkFallbacks: 0,
    };
  }

  public computeManifestHash(rootDir: string): string {
    const configNames = [...MANIFEST_FILENAMES, LOCKFILE_FILENAME];
    let canonical = '';
    for (const name of configNames) {
      const fullPath = this.host.resolvePath(rootDir, name);
      if (this.host.fileExists(fullPath)) {
        const content = this.host.readFile(fullPath) ?? '';
        canonical += `${name}\0${content}\0`;
      }
    }
    return sha256Text(canonical);
  }

  /**
   * Invalidates the entire cache if manifest or lockfile contents changed for `rootDir`.
   */
  public syncManifestHash(rootDir: string): boolean {
    const nextHash = this.computeManifestHash(rootDir);
    if (this.manifestHash !== null && this.manifestHash !== nextHash) {
      this.clearCache();
      this.manifestHash = nextHash;
      return true;
    }
    this.manifestHash = nextHash;
    return false;
  }

  private registerReverseEdges(filePath: string, dependencies: ResolvedImportEdge[]): void {
    const previous = this.fileRecords.get(filePath);
    if (previous) {
      for (const oldDep of previous.dependencies) {
        const rev = this.reverseDependencies.get(oldDep.targetFilePath);
        if (rev) {
          rev.delete(filePath);
          if (rev.size === 0) this.reverseDependencies.delete(oldDep.targetFilePath);
        }
      }
    }
    for (const dep of dependencies) {
      let rev = this.reverseDependencies.get(dep.targetFilePath);
      if (!rev) {
        rev = new Set<string>();
        this.reverseDependencies.set(dep.targetFilePath, rev);
      }
      rev.add(filePath);
    }
  }

  /**
   * Formats a path cleanly for cycle & error diagnostics.
   */
  public formatDisplayPath(targetPath: string, rootDir?: string): string {
    const normTarget = targetPath.replace(/\\/g, '/');
    if (rootDir) {
      const normRoot = rootDir.replace(/\\/g, '/').replace(/\/+$/, '');
      if (normTarget.startsWith(normRoot + '/')) {
        return normTarget.slice(normRoot.length + 1);
      }
    }
    const parts = normTarget.split('/');
    return parts.slice(-2).join('/') || normTarget;
  }

  /**
   * Discovers the owning manifest & lockfile for any file or directory.
   */
  public discoverPackageContext(startFileOrDir: string): PackageContext | null {
    const startDir = this.host.isDirectory?.(startFileOrDir)
      ? this.host.resolvePath(startFileOrDir, '.')
      : this.host.dirname(startFileOrDir);

    const manifestResult = findManifestInHost(this.host, startDir);
    if (!manifestResult) {
      const lockCandidate = this.host.resolvePath(startDir, LOCKFILE_FILENAME);
      if (this.host.fileExists(lockCandidate)) {
        const lockText = this.host.readFile(lockCandidate);
        if (lockText !== null) {
          return {
            rootDir: startDir,
            lockfile: parseLockfile(lockText),
            vendorDir: this.host.resolvePath(startDir, 'vendor'),
          };
        }
      }
      return null;
    }

    const lockPath = this.host.resolvePath(manifestResult.rootDir, LOCKFILE_FILENAME);
    let lockfile: TypeLangLockfile | undefined;
    if (this.host.fileExists(lockPath)) {
      const rawLock = this.host.readFile(lockPath);
      if (rawLock !== null) {
        lockfile = parseLockfile(rawLock);
      }
    }

    return {
      rootDir: manifestResult.rootDir,
      manifestResult,
      manifest: manifestResult.manifest,
      lockfile,
      vendorDir: this.host.resolvePath(manifestResult.rootDir, 'vendor'),
    };
  }

  /**
   * Resolves a module name or path/alias/Git-URL into a concrete file path + remaining inline submodule segments.
   */
  public resolveModuleTarget(
    modulePath: string[],
    fromFilePath: string,
    ownPkgContext?: PackageContext | null
  ): {
    filePath: string | null;
    remainingSegments: string[];
    error?: string;
  } {
    if (modulePath.length === 0) return { filePath: null, remainingSegments: [] };

    const head = modulePath[0];
    const currentDir = this.host.dirname(fromFilePath);
    const pkgCtx = ownPkgContext ?? this.discoverPackageContext(fromFilePath);

    // 1. Direct relative path import ("./utils", "../shared/math", "./folder")
    if (head.startsWith('./') || head.startsWith('../') || head === '.' || head === '..') {
      const resolved = this.probeFileOrDir(currentDir, head);
      if (!resolved) {
        return {
          filePath: null,
          remainingSegments: [],
          error: `Cannot find local module '${head}' imported from '${this.formatDisplayPath(fromFilePath, pkgCtx?.rootDir)}'.`,
        };
      }
      return { filePath: resolved, remainingSegments: modulePath.slice(1) };
    }

    // 2. Manifest path alias (e.g. "@/models/user" matching "@/*": "src/*")
    if (pkgCtx?.manifest?.paths) {
      let aliasedTarget: string | null = null;
      try {
        aliasedTarget = expandPathAlias(head, pkgCtx.manifest);
      } catch (err: any) {
        return { filePath: null, remainingSegments: [], error: err?.message || String(err) };
      }

      if (aliasedTarget) {
        const resolved = this.probeFileOrDir(pkgCtx.rootDir, aliasedTarget);
        if (!resolved) {
          return {
            filePath: null,
            remainingSegments: [],
            error: `Cannot find module '${head}' (resolved via path alias to '${aliasedTarget}') in project '${pkgCtx.manifest.name}'.`,
          };
        }
        if (!this.isPathInsideRoot(pkgCtx.rootDir, resolved)) {
          return {
            filePath: null,
            remainingSegments: [],
            error: `Path alias '${head}' resolved outside project root '${pkgCtx.rootDir}'.`,
          };
        }
        return { filePath: resolved, remainingSegments: modulePath.slice(1) };
      }
    }

    // 3. Declared manifest dependency alias (e.g. `dependencies = { MathLib = "github.com/org/repo@v1.0.0" }`)
    if (pkgCtx?.manifest?.dependencies && Object.prototype.hasOwnProperty.call(pkgCtx.manifest.dependencies, head)) {
      const depSpec = pkgCtx.manifest.dependencies[head];
      const subpath = modulePath.slice(1).join('/');
      return this.resolveGitPackageFile(depSpec, subpath, pkgCtx, head);
    }

    // 4. Direct Go-style Git URL import ("github.com/org/repo", "github.com/org/repo/vec", "https://...")
    if (looksLikeGitSpecifier(head)) {
      try {
        const parsed = parseGitDependencySpec(head);
        const subpath = parsed.subpath || (modulePath.length > 1 ? modulePath.slice(1).join('/') : undefined);
        // Check if lockfile or manifest knows a more specific spec/subdir for this canonical key
        const matchingDep = this.findDependencyByCanonical(parsed.canonicalKey, pkgCtx);
        return this.resolveGitPackageFile(
          matchingDep ?? parsed.canonicalKey,
          subpath,
          pkgCtx,
          head,
          parsed.canonicalKey
        );
      } catch (err: any) {
        return { filePath: null, remainingSegments: [], error: err?.message || String(err) };
      }
    }

    // 5. Fallback to conventional sibling/project source lookup (e.g. import MathHelpers.{ ... })
    const sibling = this.resolveModuleNameToFile(head, currentDir);
    if (sibling && sibling !== fromFilePath) {
      return { filePath: sibling, remainingSegments: modulePath.slice(1) };
    }
    if (pkgCtx && pkgCtx.rootDir !== currentDir) {
      const fromRoot = this.resolveModuleNameToFile(head, pkgCtx.rootDir);
      if (fromRoot && fromRoot !== fromFilePath) {
        return { filePath: fromRoot, remainingSegments: modulePath.slice(1) };
      }
    }

    return { filePath: null, remainingSegments: [] };
  }

  private findDependencyByCanonical(canonicalKey: string, pkgCtx: PackageContext | null): string | null {
    if (!pkgCtx?.manifest?.dependencies) return null;
    for (const spec of Object.values(pkgCtx.manifest.dependencies)) {
      try {
        const parsed = parseGitDependencySpec(spec);
        if (parsed.canonicalKey === canonicalKey) {
          return typeof spec === 'string' ? spec : spec.git;
        }
      } catch {
        // ignore invalid sibling entry
      }
    }
    return null;
  }

  private resolveGitPackageFile(
    depSpec: string | { git: string; tag?: string; branch?: string; rev?: string; subdir?: string },
    subpath: string | undefined,
    pkgCtx: PackageContext | null,
    displayName: string,
    overrideCanonical?: string
  ): { filePath: string | null; remainingSegments: string[]; error?: string } {
    let parsed;
    try {
      parsed = parseGitDependencySpec(depSpec);
    } catch (err: any) {
      return { filePath: null, remainingSegments: [], error: err?.message || String(err) };
    }

    const canonical = overrideCanonical || parsed.canonicalKey;
    const lockfile = pkgCtx?.lockfile || this.rootPackageContext?.lockfile;
    const locked = lockfile?.packages?.[canonical];

    if (!locked) {
      return {
        filePath: null,
        remainingSegments: [],
        error: `Dependency '${displayName}' (${canonical}) is not locked in ${LOCKFILE_FILENAME}. Run \`typelang install\` first.`,
      };
    }

    const subdir = locked.subdir || parsed.subdir || '';
    if (subdir) {
      try {
        validateSafeSubdir(subdir);
      } catch (err: any) {
        return { filePath: null, remainingSegments: [], error: err?.message || String(err) };
      }
    }

    const safeCanonical = validateSafeSubdir(canonical);

    // Precedence 1: project-local or root-workspace vendor/ directory (supports offline & air-gapped repos)
    let packageBaseDir: string | null = null;
    const candidateVendorDirs = [pkgCtx?.vendorDir, this.rootPackageContext?.vendorDir]
      .filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);
    for (const vendorRootDir of candidateVendorDirs) {
      const vendoredRoot = this.host.resolvePath(vendorRootDir, safeCanonical);
      if (!this.isPathInsideRoot(vendorRootDir, vendoredRoot)) continue;
      const vendoredDir = subdir ? this.host.resolvePath(vendoredRoot, subdir) : vendoredRoot;
      if (this.directoryOrEntryExists(vendoredDir)) {
        if (this.host.verifyIntegrity && !subdir) {
          const check = this.host.verifyIntegrity(vendoredRoot, locked.integrity);
          if (!check.ok) {
            return {
              filePath: null,
              remainingSegments: [],
              error: `Integrity verification failed for vendored package '${canonical}' (${check.reason || 'hash mismatch'}). Expected ${locked.integrity}, got ${check.actual || 'unknown'}.`,
            };
          }
        }
        packageBaseDir = vendoredDir;
        break;
      }
    }

    // Precedence 2: global shared repository cache (~/.typelang/cache/git/<canonical>/<commit>)
    if (!packageBaseDir) {
      const cacheRoot = this.host.getGlobalCacheDir?.();
      if (cacheRoot) {
        const commitRoot = this.host.resolvePath(cacheRoot, `${safeCanonical}/${locked.commit}`);
        const candidateDir = subdir ? this.host.resolvePath(commitRoot, subdir) : commitRoot;
        if (this.isPathInsideRoot(cacheRoot, commitRoot) && this.directoryOrEntryExists(candidateDir)) {
          if (this.host.verifyIntegrity) {
            const check = this.host.verifyIntegrity(commitRoot, locked.integrity);
            if (!check.ok) {
              return {
                filePath: null,
                remainingSegments: [],
                error: `Integrity verification failed for cached package '${canonical}@${locked.commit.slice(0, 7)}' (${check.reason || 'checksum mismatch'}). Run \`typelang install\` to repair the cache.`,
              };
            }
          }
          packageBaseDir = candidateDir;
        }
      }
    }

    if (!packageBaseDir) {
      return {
        filePath: null,
        remainingSegments: [],
        error: `Locked dependency '${canonical}' (${locked.commit.slice(0, 7)}) is missing from cache and vendor/. Run \`typelang install\`.`,
      };
    }

    // Resolve entry or subpath inside packageBaseDir
    if (subpath && subpath.trim()) {
      const safeSub = subpath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (safeSub.split('/').includes('..')) {
        return {
          filePath: null,
          remainingSegments: [],
          error: `Import subpath '${subpath}' cannot escape package '${canonical}'.`,
        };
      }
      const candidates = [safeSub, `src/${safeSub}`, safeSub.toLowerCase(), `src/${safeSub.toLowerCase()}`];
      for (const c of candidates) {
        const found = this.probeFileOrDir(packageBaseDir, c);
        if (found && this.isPathInsideRoot(packageBaseDir, found)) {
          return { filePath: found, remainingSegments: [] };
        }
      }
      return {
        filePath: null,
        remainingSegments: [],
        error: `Cannot find module subpath '${subpath}' inside package '${canonical}'.`,
      };
    }

    // Look for package's own manifest entry first
    let entryFile: string | null = null;
    try {
      const depManifest = findManifestInHost(this.host, packageBaseDir);
      if (depManifest && this.isPathInsideRoot(packageBaseDir, depManifest.filePath) && depManifest.manifest.entry) {
        const fromDepEntry = this.probeFileOrDir(depManifest.rootDir, depManifest.manifest.entry);
        if (fromDepEntry && this.isPathInsideRoot(packageBaseDir, fromDepEntry)) {
          entryFile = fromDepEntry;
        }
      }
    } catch {
      // Ignore malformed nested manifest here; fall back to standard entry probes
    }

    if (!entryFile) {
      const defaultEntries = [
        'src/lib.tl',
        'src/main.tl',
        'src/index.tl',
        'lib.tl',
        'main.tl',
        'index.tl',
        `${parsed.defaultAlias}.tl`,
      ];
      for (const rel of defaultEntries) {
        const candidate = this.host.resolvePath(packageBaseDir, rel);
        if (this.host.fileExists(candidate) && this.isPathInsideRoot(packageBaseDir, candidate)) {
          entryFile = candidate;
          break;
        }
      }
    }

    if (!entryFile) {
      return {
        filePath: null,
        remainingSegments: [],
        error: `Package '${canonical}' has no entrypoint (checked manifest 'entry', src/lib.tl, src/main.tl, lib.tl, main.tl, index.tl).`,
      };
    }

    return { filePath: entryFile, remainingSegments: [] };
  }

  private directoryOrEntryExists(dirPath: string): boolean {
    if (this.host.isDirectory?.(dirPath)) return true;
    return (
      this.host.fileExists(this.host.resolvePath(dirPath, 'typelang.toml')) ||
      this.host.fileExists(this.host.resolvePath(dirPath, 'typelang.jsonc')) ||
      this.host.fileExists(this.host.resolvePath(dirPath, 'typelang.json')) ||
      this.host.fileExists(this.host.resolvePath(dirPath, 'src/main.tl')) ||
      this.host.fileExists(this.host.resolvePath(dirPath, 'main.tl')) ||
      this.host.fileExists(this.host.resolvePath(dirPath, 'lib.tl'))
    );
  }

  private probeFileOrDir(baseDir: string, relPath: string): string | null {
    const cleaned = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const candidates: string[] = [];

    if (cleaned.endsWith('.tl') || cleaned.endsWith('.typelang')) {
      candidates.push(cleaned);
    } else {
      candidates.push(`${cleaned}.tl`, `${cleaned}.typelang`, cleaned);
    }
    candidates.push(`${cleaned}/index.tl`, `${cleaned}/main.tl`, `${cleaned}/mod.tl`);

    for (const candidate of candidates) {
      const fullPath = this.host.resolvePath(baseDir, candidate);
      if (this.host.fileExists(fullPath) && !this.host.isDirectory?.(fullPath)) {
        return fullPath;
      }
    }
    return null;
  }

  private isPathInsideRoot(rootDir: string, targetPath: string): boolean {
    const normRoot = this.host.resolvePath(rootDir, '.').replace(/\\/g, '/').replace(/\/+$/, '');
    const normTarget = targetPath.replace(/\\/g, '/');
    return normTarget === normRoot || normTarget.startsWith(normRoot + '/');
  }

  /**
   * Resolves a bare module name to a physical file path using standard naming conventions.
   * e.g., "ScratchMath" -> "./ScratchMath.tl" or "./scratch_math.tl"
   */
  public resolveModuleNameToFile(moduleName: string, currentDirPath: string): string | null {
    const snakeCase = moduleName.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

    const candidates = [
      `${moduleName}.tl`,
      `${snakeCase}.tl`,
      `src/${moduleName}.tl`,
      `src/${snakeCase}.tl`,
    ];

    for (const candidate of candidates) {
      const fullPath = this.host.resolvePath(currentDirPath, candidate);
      if (this.host.fileExists(fullPath) && !this.host.isDirectory?.(fullPath)) {
        return fullPath;
      }
    }

    return null;
  }

  /**
   * Compiles and type-checks a specific file and its transitive dependencies, returning its exported TypeEnv.
   */
  public checkFile(filePath: string): TypeEnv | null {
    // Two-phase dirty propagation: re-check pending edited files first so
    // importers stay cached when a dependency's public interface hash is unchanged.
    if (this.compilationStack.length === 0 && this.pendingEditedFiles.size > 0) {
      const pendingKeys = Array.from(this.pendingEditedFiles.keys());
      for (const pendingPath of pendingKeys) {
        if (this.pendingEditedFiles.has(pendingPath)) {
          this.checkFileInternal(pendingPath);
        }
      }
    }
    const outcome = this.checkFileInternal(filePath);
    return outcome.env;
  }

  private invalidateReverseDependents(filePath: string): void {
    const normalizedPath = this.host.resolvePath(filePath, '.');
    const toInvalidate = new Set<string>();
    const queue: string[] = [];

    const seed = (key: string) => {
      const dependents = this.reverseDependencies.get(key);
      if (!dependents) return;
      for (const dep of dependents) {
        if (dep !== normalizedPath && dep !== filePath && !toInvalidate.has(dep)) {
          toInvalidate.add(dep);
          queue.push(dep);
        }
      }
    };
    seed(filePath);
    seed(normalizedPath);

    while (queue.length > 0) {
      const current = queue.shift()!;
      const dependents = this.reverseDependencies.get(current);
      if (!dependents) continue;
      for (const dep of dependents) {
        if (dep !== normalizedPath && dep !== filePath && !toInvalidate.has(dep)) {
          toInvalidate.add(dep);
          queue.push(dep);
        }
      }
    }

    if (toInvalidate.size === 0) return;

    for (const target of toInvalidate) {
      if (this.currentlyCompiling.has(target)) continue;
      const rec = this.fileRecords.get(target);
      if (rec) {
        for (const edge of rec.dependencies) {
          const rev = this.reverseDependencies.get(edge.targetFilePath);
          if (rev) {
            rev.delete(target);
            if (rev.size === 0) this.reverseDependencies.delete(edge.targetFilePath);
          }
        }
      }
      this.pendingEditedFiles.delete(target);
      this.moduleCache.delete(target);
      this.fileAstCache.delete(target);
      this.fileRecords.delete(target);
    }

    // Keep reverse edge sets clean for invalidated nodes (while preserving edges pointing to normalizedPath if still valid)
    for (const target of toInvalidate) {
      if (!this.currentlyCompiling.has(target)) {
        this.reverseDependencies.delete(target);
      }
    }

    this.diagnostics = this.diagnostics.filter(d => !d.file || !toInvalidate.has(d.file));
    this.cacheStats.invalidated += toInvalidate.size;
  }

  private checkFileInternal(filePath: string): ResolvedModuleOutcome {
    const normalizedPath = this.host.resolvePath(filePath, '.');

    if (this.moduleCache.has(normalizedPath)) {
      this.cacheStats.hits++;
      const existing = this.fileRecords.get(normalizedPath);
      return {
        env: this.moduleCache.get(normalizedPath)!,
        targetFilePath: normalizedPath,
        unwrappedModuleName: existing?.unwrappedModuleName,
      } as ResolvedModuleOutcome;
    }
    this.cacheStats.misses++;

    // Consume any pending edited metadata so re-entrant imports never double-compile
    const pendingEdit = this.pendingEditedFiles.get(normalizedPath);
    if (pendingEdit) {
      this.pendingEditedFiles.delete(normalizedPath);
    }

    // Explicit cycle detection with ordered import chain trace
    const cycleIdx = this.compilationStack.indexOf(normalizedPath);
    if (cycleIdx !== -1 || this.currentlyCompiling.has(normalizedPath)) {
      const cycleNodes = cycleIdx !== -1
        ? [...this.compilationStack.slice(cycleIdx), normalizedPath]
        : [normalizedPath];
      const pkgCtx = this.discoverPackageContext(normalizedPath);
      const chainText = cycleNodes
        .map(p => this.formatDisplayPath(p, pkgCtx?.rootDir))
        .join(' -> ');
      return {
        env: null,
        targetFilePath: normalizedPath,
        error: `Circular dependency detected: ${chainText}`,
      };
    }

    const source = this.host.readFile(normalizedPath);
    if (source === null) {
      if (pendingEdit) this.invalidateReverseDependents(normalizedPath);
      return {
        env: null,
        targetFilePath: normalizedPath,
        error: `File not found: ${normalizedPath}`,
      };
    }

    // Clear any stale diagnostics from a previous failed parse/check of this file
    this.diagnostics = this.diagnostics.filter(d => d.file !== normalizedPath);

    let pkgCtx: PackageContext | null = null;
    try {
      pkgCtx = this.discoverPackageContext(normalizedPath);
    } catch (manifestErr: any) {
      if (pendingEdit) this.invalidateReverseDependents(normalizedPath);
      this.diagnostics.push({
        line: 1,
        col: 1,
        severity: 'error',
        category: 'Module Resolution',
        message: manifestErr?.message || String(manifestErr),
        file: normalizedPath,
      });
      return { env: null, targetFilePath: normalizedPath, error: manifestErr?.message || String(manifestErr) };
    }

    if (this.compilationStack.length === 0 && pkgCtx) {
      this.rootPackageContext = pkgCtx;
    }

    this.currentlyCompiling.add(normalizedPath);
    this.compilationStack.push(normalizedPath);

    const fileDependencies: ResolvedImportEdge[] = [];
    const depInterfaceHashes: Record<string, string> = {};
    let nextDeclCache: DeclarationCacheTable | undefined;
    const declStats: CheckerCacheStats = {
      declCacheHits: 0,
      declCacheMisses: 0,
      bulkFallbacks: 0,
    };

    const checker = new TypeChecker({
      currentFile: normalizedPath,
      previousDeclCache: pendingEdit?.declCache,
      cacheStats: declStats,
      getImportedInterfaceHash: () => {
        if (fileDependencies.length === 0) return '';
        const parts = fileDependencies
          .map(d => `${d.specifierKey}=>${d.targetFilePath}:${depInterfaceHashes[d.targetFilePath] ?? ''}`)
          .sort();
        return sha256Text(parts.join('\n'));
      },
      onDeclCacheReady: (table) => {
        nextDeclCache = table;
      },
      resolveModuleRef: (modulePath: string[]) => {
        const res = this.resolveModuleTarget(modulePath, normalizedPath, pkgCtx);
        if (res.error) {
          return { env: null, error: res.error };
        }
        if (!res.filePath) {
          return null;
        }
        if (res.filePath === normalizedPath) {
          const selfChain = `${this.formatDisplayPath(normalizedPath, pkgCtx?.rootDir)} -> ${this.formatDisplayPath(normalizedPath, pkgCtx?.rootDir)}`;
          return { env: null, error: `Circular dependency detected: ${selfChain}` };
        }
        const depOutcome = this.checkFileInternal(res.filePath);
        if (depOutcome.error || !depOutcome.env) {
          return { env: null, error: depOutcome.error || `Failed to compile dependency '${res.filePath}'.` };
        }

        const depRec = this.fileRecords.get(res.filePath);
        if (depRec?.interfaceHash) {
          depInterfaceHashes[res.filePath] = depRec.interfaceHash;
        }

        let finalTargetEnv: TypeEnv | undefined = depOutcome.env;
        for (const seg of res.remainingSegments) {
          if (!finalTargetEnv) break;
          finalTargetEnv = finalTargetEnv.modules.get(seg);
        }

        if (!finalTargetEnv) {
          return {
            env: null,
            error: `Submodule '${res.remainingSegments.join('.')}' not found in '${this.formatDisplayPath(res.filePath, pkgCtx?.rootDir)}'.`,
          };
        }

        fileDependencies.push({
          specifierKey: modulePath.join('\0'),
          modulePath: [...modulePath],
          targetFilePath: res.filePath,
          remainingSubmoduleSegments: res.remainingSegments,
          unwrappedModuleName: depRec?.unwrappedModuleName,
        });

        return {
          env: finalTargetEnv,
          targetFilePath: res.filePath,
        };
      },
      resolveMissingImportCandidates: (symbolName: string) => {
        return this.findExportedSymbolCandidates(symbolName, normalizedPath, pkgCtx);
      },
      resolveModule: (moduleName: string) => {
        const res = this.resolveModuleTarget([moduleName], normalizedPath, pkgCtx);
        if (!res.filePath) return null;
        return this.checkFile(res.filePath);
      },
    });

    try {
      const lexer = new Lexer(source);
      const parser = new Parser(lexer.tokenize());
      const ast = parser.parseProgram();

      this.fileAstCache.set(normalizedPath, ast);

      const env = checker.checkProgram(ast);

      this.cacheStats.declCacheHits += declStats.declCacheHits;
      this.cacheStats.declCacheMisses += declStats.declCacheMisses;
      this.cacheStats.bulkFallbacks += declStats.bulkFallbacks;

      let hadErrors = false;
      for (const diag of checker.diagnostics) {
        if (diag.severity === 'error') hadErrors = true;
        this.diagnostics.push({
          ...diag,
          file: diag.file || normalizedPath,
        });
      }

      const { exportedEnv, unwrappedModuleName } = this.extractModuleEnv(env, ast, normalizedPath);
      const contentHash = pendingEdit?.contentHash ?? sha256Text(source);
      const interfaceHash = computeModuleInterfaceHash(exportedEnv, unwrappedModuleName);

      this.registerReverseEdges(normalizedPath, fileDependencies);
      this.moduleCache.set(normalizedPath, exportedEnv);
      this.fileRecords.set(normalizedPath, {
        filePath: normalizedPath,
        contentHash,
        interfaceHash,
        depInterfaceHashes,
        declCache: nextDeclCache,
        hadErrors,
        ast,
        checker,
        env,
        exportedEnv,
        unwrappedModuleName,
        dependencies: fileDependencies,
        packageContext: pkgCtx,
      });

      this.compilationStack.pop();
      this.currentlyCompiling.delete(normalizedPath);

      if (pendingEdit) {
        const interfaceUnchanged =
          !pendingEdit.hadErrors &&
          !hadErrors &&
          pendingEdit.interfaceHash === interfaceHash &&
          pendingEdit.unwrappedModuleName === unwrappedModuleName;
        if (interfaceUnchanged) {
          this.cacheStats.earlyCutoffs++;
        } else {
          this.invalidateReverseDependents(normalizedPath);
        }
      }

      return {
        env: exportedEnv,
        targetFilePath: normalizedPath,
      };
    } catch (err: any) {
      this.compilationStack.pop();
      this.currentlyCompiling.delete(normalizedPath);
      if (pendingEdit) {
        this.invalidateReverseDependents(normalizedPath);
      }
      this.diagnostics.push({
        line: err?.loc?.line || 1,
        col: err?.loc?.col || 1,
        endLine: err?.loc?.endLine,
        endCol: err?.loc?.endCol,
        severity: 'error',
        category: 'Syntax Error',
        message: err?.message || String(err),
        file: normalizedPath,
      });
      return { env: null, targetFilePath: normalizedPath, error: err?.message || String(err) };
    }
  }

  /**
   * Builds a strict public module view for a compiled file:
   * Only explicitly `export`-ed symbols, types, GADTs, constructors, and modules are visible externally.
   */
  private extractModuleEnv(
    env: TypeEnv,
    ast: Program,
    filePath: string
  ): { exportedEnv: TypeEnv; unwrappedModuleName?: string } {
    // If a file explicitly exports a single `module X { ... }`, return that module namespace directly
    if (env.exports.size === 1) {
      const exportName = Array.from(env.exports)[0];
      if (env.modules.has(exportName)) {
        const innerMod = env.modules.get(exportName)!;
        return {
          exportedEnv: { ...innerMod, isFileModule: true, filePath },
          unwrappedModuleName: exportName,
        };
      }
    }

    // Also support single legacy file module wrapper when top-level has exactly one `module X` and zero other exports
    const topModules = ast.statements.filter(s => s.kind === 's_module');
    const topExports = ast.statements.filter(s => 'isExported' in s && Boolean((s as any).isExported));
    if (topExports.length === 0 && topModules.length === 1 && env.modules.has((topModules[0] as any).name)) {
      // Top-level `module X { ... }` without leading `export` on module wrapper: expose only `X`'s exports if accessed via X
      const modName = (topModules[0] as any).name;
      const innerMod = env.modules.get(modName)!;
      if (innerMod.exports.size > 0) {
        return {
          exportedEnv: { ...innerMod, isFileModule: true, filePath },
          unwrappedModuleName: modName,
        };
      }
    }

    // Implicit file module: keep track of ALL top-level declared names for accurate "private symbol" diagnostics,
    // while exposing ONLY `env.exports` cleanly.
    const declaredNames = new Set<string>();
    for (const stmt of ast.statements) {
      if (stmt.kind === 's_let' || stmt.kind === 's_function' || stmt.kind === 's_module') {
        declaredNames.add(stmt.name);
      } else if (stmt.kind === 's_type_alias') {
        declaredNames.add(stmt.decl.name);
      } else if (stmt.kind === 's_gadt') {
        declaredNames.add(stmt.decl.name);
        for (const c of stmt.decl.constructors) declaredNames.add(c.name);
      }
    }

    const base = createInitialEnv();
    const modEnv: TypeEnv = {
      vars: new Map(),
      mutVars: new Set(),
      gadts: new Map(),
      typeAliases: new Map(),
      modules: new Map(),
      exports: new Set(Array.from(env.exports)),
      defLocs: new Map(),
      docs: new Map(),
      declaredNames,
      isFileModule: true,
      filePath,
    };

    for (const name of declaredNames) {
      if (env.vars.has(name) && env.exports.has(name)) modEnv.vars.set(name, env.vars.get(name)!);
      if (env.mutVars.has(name) && env.exports.has(name)) modEnv.mutVars.add(name);
      if (env.typeAliases.has(name) && env.exports.has(name)) modEnv.typeAliases.set(name, env.typeAliases.get(name)!);
      if (env.gadts.has(name) && env.exports.has(name)) modEnv.gadts.set(name, env.gadts.get(name)!);
      if (env.modules.has(name) && env.exports.has(name)) modEnv.modules.set(name, env.modules.get(name)!);
      if (env.defLocs?.has(name)) modEnv.defLocs!.set(name, { ...env.defLocs.get(name)!, file: filePath });
      if (env.docs?.has(name)) modEnv.docs!.set(name, env.docs.get(name)!);
    }

    // Preserve exported constructor functions belonging to exported GADTs
    for (const exp of Array.from(env.exports)) {
      if (!modEnv.vars.has(exp) && env.vars.has(exp)) {
        modEnv.vars.set(exp, env.vars.get(exp)!);
      }
      if (!modEnv.typeAliases.has(exp) && env.typeAliases.has(exp)) {
        modEnv.typeAliases.set(exp, env.typeAliases.get(exp)!);
      }
      if (!modEnv.gadts.has(exp) && env.gadts.has(exp)) {
        modEnv.gadts.set(exp, env.gadts.get(exp)!);
      }
      if (!modEnv.modules.has(exp) && env.modules.has(exp)) {
        modEnv.modules.set(exp, env.modules.get(exp)!);
      }
      if (env.defLocs?.has(exp)) {
        modEnv.defLocs!.set(exp, { ...env.defLocs.get(exp)!, file: filePath });
      }
      if (env.docs?.has(exp)) {
        modEnv.docs!.set(exp, env.docs.get(exp)!);
      }
    }

    // Keep base empty if not needed directly
    void base;
    return { exportedEnv: modEnv };
  }

  public getFileAst(filePath: string): Program | undefined {
    const normalizedPath = this.host.resolvePath(filePath, '.');
    return this.fileAstCache.get(normalizedPath) || this.fileAstCache.get(filePath);
  }

  public getFileRecord(filePath: string): CompiledFileRecord | undefined {
    const normalizedPath = this.host.resolvePath(filePath, '.');
    return this.fileRecords.get(normalizedPath) || this.fileRecords.get(filePath);
  }

  public getAllFileRecords(): CompiledFileRecord[] {
    return Array.from(this.fileRecords.values());
  }

  /**
   * Computes a clean relative or manifest-alias import specifier from `fromFilePath` to `targetFilePath`.
   */
  public computeImportSpecifier(
    fromFilePath: string,
    targetFilePath: string,
    pkgCtx?: PackageContext | null
  ): string {
    const normFrom = fromFilePath.replace(/\\/g, '/');
    const normTarget = targetFilePath.replace(/\\/g, '/');
    const stripExt = (p: string) => p.replace(/\.(tl|typelang)$/i, '');
    const ctx = pkgCtx ?? this.discoverPackageContext(fromFilePath);

    // Prefer manifest path aliases (e.g. "@/*": "src/*") when cleanly mapped
    if (ctx?.manifest?.paths) {
      const rootNorm = ctx.rootDir.replace(/\\/g, '/').replace(/\/+$/, '');
      if (normTarget.startsWith(rootNorm + '/')) {
        const relFromRoot = stripExt(normTarget.slice(rootNorm.length + 1));
        for (const [aliasPattern, targetPattern] of Object.entries(ctx.manifest.paths)) {
          if (aliasPattern.endsWith('/*') && targetPattern.endsWith('/*')) {
            const targetPrefix = targetPattern.slice(0, -1).replace(/^\.\//, '');
            const aliasPrefix = aliasPattern.slice(0, -1);
            if (relFromRoot.startsWith(targetPrefix)) {
              const suffix = relFromRoot.slice(targetPrefix.length);
              if (suffix && !suffix.includes('..')) {
                return `${aliasPrefix}${suffix}`;
              }
            }
          }
        }
      }
    }

    // Fallback to relative POSIX path
    const fromDir = this.host.dirname(normFrom).replace(/\\/g, '/');
    const fromParts = fromDir.split('/').filter(Boolean);
    const targetParts = stripExt(normTarget).split('/').filter(Boolean);
    let common = 0;
    while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) {
      common++;
    }
    const ups = fromParts.length - common;
    const downs = targetParts.slice(common);
    if (ups === 0) {
      return './' + (downs.join('/') || 'index');
    }
    return '../'.repeat(ups) + downs.join('/');
  }

  /**
   * Discovers candidate workspace `.tl` modules for import-path autocomplete and cross-file tooling.
   */
  public listWorkspaceSourceFiles(fromFilePath: string, pkgCtx?: PackageContext | null): string[] {
    const ctx = pkgCtx ?? this.discoverPackageContext(fromFilePath);
    const rootDir = ctx?.rootDir || this.host.dirname(fromFilePath);
    const files = this.host.listFiles ? this.host.listFiles(rootDir) : [];
    const results: string[] = [];
    const normRoot = rootDir.replace(/\\/g, '/').replace(/\/+$/, '');
    for (const f of files) {
      const norm = f.replace(/\\/g, '/');
      if (!/\.(tl|typelang)$/i.test(norm)) continue;
      if (norm.includes('/.typelang/') || norm.includes('/node_modules/')) continue;
      if (norm.startsWith(normRoot + '/vendor/')) continue;
      results.push(this.host.resolvePath(f, '.'));
    }
    return results.sort();
  }

  /**
   * Finds exported declarations matching `symbolName` across other workspace source files
   * without triggering recursive full type checks or mutating workspace diagnostics.
   */
  public findExportedSymbolCandidates(
    symbolName: string,
    fromFilePath: string,
    pkgCtx?: PackageContext | null
  ): Array<{ moduleSpecifier: string; filePath: string }> {
    const normFrom = this.host.resolvePath(fromFilePath, '.');
    const ctx = pkgCtx ?? this.discoverPackageContext(fromFilePath);
    const files = this.listWorkspaceSourceFiles(normFrom, ctx);
    const candidates: Array<{ moduleSpecifier: string; filePath: string }> = [];

    for (const filePath of files) {
      if (filePath === normFrom) continue;

      const cachedRec = this.fileRecords.get(filePath);
      if (cachedRec) {
        if (cachedRec.exportedEnv.exports.has(symbolName)) {
          candidates.push({
            moduleSpecifier: this.computeImportSpecifier(normFrom, filePath, ctx),
            filePath,
          });
        }
        continue;
      }

      const raw = this.host.readFile(filePath);
      if (!raw || !raw.includes('export') || !raw.includes(symbolName)) continue;

      try {
        const lexer = new Lexer(raw);
        const parser = new Parser(lexer.tokenize());
        const ast = parser.parseProgram(true);
        const hasExport = ast.statements.some(stmt => {
          if (!('isExported' in stmt) || !(stmt as any).isExported) return false;
          if (stmt.kind === 's_function' || stmt.kind === 's_let' || stmt.kind === 's_module') {
            return stmt.name === symbolName;
          }
          if (stmt.kind === 's_type_alias') return stmt.decl.name === symbolName;
          if (stmt.kind === 's_gadt') {
            return stmt.decl.name === symbolName || stmt.decl.constructors.some(c => c.name === symbolName);
          }
          return false;
        });
        if (hasExport) {
          candidates.push({
            moduleSpecifier: this.computeImportSpecifier(normFrom, filePath, ctx),
            filePath,
          });
        }
      } catch {
        // Ignore unparseable sibling files during quick-fix discovery
      }
    }

    return candidates;
  }

  /**
   * Lists import-path completions (manifest aliases, relative paths, declared deps, locked Git/Gist URLs).
   */
  public listImportPathSuggestions(
    fromFilePath: string,
    pkgCtx?: PackageContext | null
  ): Array<{ specifier: string; kind: 'alias' | 'relative' | 'dependency' | 'git'; detail: string; filePath?: string }> {
    const normFrom = this.host.resolvePath(fromFilePath, '.');
    const ctx = pkgCtx ?? this.discoverPackageContext(normFrom);
    const out: Array<{ specifier: string; kind: 'alias' | 'relative' | 'dependency' | 'git'; detail: string; filePath?: string }> = [];
    const seen = new Set<string>();
    const pushUnique = (item: { specifier: string; kind: 'alias' | 'relative' | 'dependency' | 'git'; detail: string; filePath?: string }) => {
      if (seen.has(item.specifier)) return;
      seen.add(item.specifier);
      out.push(item);
    };

    const stripExt = (p: string) => p.replace(/\.(tl|typelang)$/i, '');
    const sourceFiles = this.listWorkspaceSourceFiles(normFrom, ctx);

    // 1. Relative and manifest alias specs for project .tl files
    for (const filePath of sourceFiles) {
      if (filePath === normFrom) continue;
      const computed = this.computeImportSpecifier(normFrom, filePath, ctx);
      const isAlias = computed.startsWith('@/') || (!computed.startsWith('./') && !computed.startsWith('../'));
      const display = this.formatDisplayPath(filePath, ctx?.rootDir);
      pushUnique({
        specifier: computed,
        kind: isAlias ? 'alias' : 'relative',
        detail: isAlias ? `Alias to ${display}` : `Local module ${display}`,
        filePath,
      });

      // Also offer the relative specifier when an alias was preferred so both styles autocomplete
      if (isAlias) {
        const fromDir = this.host.dirname(normFrom).replace(/\\/g, '/');
        const fromParts = fromDir.split('/').filter(Boolean);
        const targetParts = stripExt(filePath.replace(/\\/g, '/')).split('/').filter(Boolean);
        let common = 0;
        while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) {
          common++;
        }
        const ups = fromParts.length - common;
        const downs = targetParts.slice(common);
        const rel = ups === 0 ? './' + downs.join('/') : '../'.repeat(ups) + downs.join('/');
        pushUnique({
          specifier: rel,
          kind: 'relative',
          detail: `Relative path to ${display}`,
          filePath,
        });
      }
    }

    // 2. Declared manifest dependencies
    if (ctx?.manifest?.dependencies) {
      for (const [alias, spec] of Object.entries(ctx.manifest.dependencies)) {
        const raw = typeof spec === 'string' ? spec : spec.git;
        pushUnique({
          specifier: alias,
          kind: 'dependency',
          detail: `Manifest dependency (${raw})`,
        });
      }
    }

    // 3. Locked Git / Gist canonical URLs
    if (ctx?.lockfile?.packages) {
      for (const pkg of Object.values(ctx.lockfile.packages)) {
        pushUnique({
          specifier: pkg.canonical,
          kind: 'git',
          detail: `Locked package @ ${pkg.commit.slice(0, 7)}`,
        });
      }
    }

    return out;
  }

  /**
   * Returns all compiled files in dependency-first topological order ending with `entryFilePath`.
   */
  public getTopologicalOrder(entryFilePath: string): CompiledFileRecord[] {
    const normalizedEntry = this.host.resolvePath(entryFilePath, '.');
    const visited = new Set<string>();
    const ordered: CompiledFileRecord[] = [];

    const visit = (filePath: string) => {
      if (visited.has(filePath)) return;
      visited.add(filePath);
      const rec = this.fileRecords.get(filePath);
      if (!rec) return;
      for (const dep of rec.dependencies) {
        visit(dep.targetFilePath);
      }
      ordered.push(rec);
    };

    visit(normalizedEntry);
    return ordered;
  }

  /**
   * Checks a file's SHA-256 content hash against the cached record and only invalidates
   * it (plus its transitive dependents) when content actually changed or disappeared.
   */
  public invalidateIfChanged(filePath: string): boolean {
    const normalizedPath = this.host.resolvePath(filePath, '.');
    const existing = this.fileRecords.get(normalizedPath);
    const source = this.host.readFile(normalizedPath);

    if (source === null) {
      if (existing || this.moduleCache.has(normalizedPath)) {
        this.invalidateFile(normalizedPath);
        return true;
      }
      return false;
    }

    if (!existing || !existing.contentHash) {
      if (this.moduleCache.has(normalizedPath)) {
        this.invalidateFile(normalizedPath);
        return true;
      }
      const hadDiags = this.diagnostics.some(d => d.file === normalizedPath || d.file === filePath);
      if (hadDiags) {
        this.diagnostics = this.diagnostics.filter(d => d.file !== normalizedPath && d.file !== filePath);
        return true;
      }
      return false;
    }

    const nextHash = sha256Text(source);
    if (nextHash === existing.contentHash) {
      return false;
    }

    // Two-phase invalidation for content edits: mark only the edited file dirty and
    // defer invalidating importers until re-check compares the new public interfaceHash.
    if (existing.interfaceHash) {
      this.pendingEditedFiles.set(normalizedPath, {
        contentHash: nextHash,
        interfaceHash: existing.interfaceHash,
        unwrappedModuleName: existing.unwrappedModuleName,
        declCache: existing.declCache,
        hadErrors: Boolean(existing.hadErrors),
      });
      for (const edge of existing.dependencies) {
        const rev = this.reverseDependencies.get(edge.targetFilePath);
        if (rev) {
          rev.delete(normalizedPath);
          if (rev.size === 0) this.reverseDependencies.delete(edge.targetFilePath);
        }
      }
      this.moduleCache.delete(normalizedPath);
      this.fileAstCache.delete(normalizedPath);
      this.fileRecords.delete(normalizedPath);
      this.diagnostics = this.diagnostics.filter(d => d.file !== normalizedPath && d.file !== filePath);
      this.cacheStats.invalidated += 1;
      return true;
    }

    this.invalidateFile(normalizedPath);
    return true;
  }

  public invalidateFile(filePath: string): void {
    const normalizedPath = this.host.resolvePath(filePath, '.');
    // BFS over indexed reverse dependencies to invalidate only affected transitive importers
    const toInvalidate = new Set<string>([filePath, normalizedPath]);
    const queue: string[] = [filePath, normalizedPath];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const dependents = this.reverseDependencies.get(current);
      if (!dependents) continue;
      for (const dep of dependents) {
        if (!toInvalidate.has(dep)) {
          toInvalidate.add(dep);
          queue.push(dep);
        }
      }
    }

    for (const target of toInvalidate) {
      const rec = this.fileRecords.get(target);
      if (rec) {
        for (const edge of rec.dependencies) {
          const rev = this.reverseDependencies.get(edge.targetFilePath);
          if (rev) {
            rev.delete(target);
            if (rev.size === 0) this.reverseDependencies.delete(edge.targetFilePath);
          }
        }
      }
      this.pendingEditedFiles.delete(target);
      this.reverseDependencies.delete(target);
      this.moduleCache.delete(target);
      this.fileAstCache.delete(target);
      this.fileRecords.delete(target);
    }

    this.diagnostics = this.diagnostics.filter(d => !d.file || !toInvalidate.has(d.file));
    this.cacheStats.invalidated += toInvalidate.size;
  }

  public clearCache(): void {
    this.moduleCache.clear();
    this.fileAstCache.clear();
    this.fileRecords.clear();
    this.reverseDependencies.clear();
    this.pendingEditedFiles.clear();
    this.compilationStack = [];
    this.currentlyCompiling.clear();
    this.rootPackageContext = null;
    this.manifestHash = null;
    this.diagnostics = [];
    this.cacheStats.fullClears++;
  }
}

/**
 * Host implementation for Node.js environments (CLI, Language Server, etc.)
 * Safely wraps Node filesystem, OS home cache path, and SHA-256 directory integrity checks
 * with in-memory overlay support and zero top-level Node built-in imports.
 */
export class NodeSystemHost implements SystemHost {
  private fs: any;
  private path: any;
  private os: any;
  private crypto: any;
  private fileOverlays = new Map<string, string>();
  private customCacheDir?: string;

  constructor(customFs?: any, customPath?: any, customCacheDir?: string) {
    this.fs = customFs;
    this.path = customPath;
    this.customCacheDir = customCacheDir;
  }

  private loadBuiltin(name: string): any {
    try {
      const proc = typeof process !== 'undefined' ? (process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }) : undefined;
      if (proc && typeof proc.getBuiltinModule === 'function') {
        return proc.getBuiltinModule(name);
      }
      if (typeof require !== 'undefined') {
        return require(name);
      }
    } catch {
      // Built-in Node modules are unavailable in browser builds
    }
    return null;
  }

  private getFs(): any {
    if (!this.fs) this.fs = this.loadBuiltin('fs');
    return this.fs;
  }

  private getPath(): any {
    if (!this.path) this.path = this.loadBuiltin('path');
    return this.path;
  }

  private getOs(): any {
    if (!this.os) this.os = this.loadBuiltin('os');
    return this.os;
  }

  private getCrypto(): any {
    if (!this.crypto) this.crypto = this.loadBuiltin('crypto');
    return this.crypto;
  }

  public setOverlay(filePath: string, content: string): void {
    const resolved = this.resolvePath(filePath, '.');
    this.fileOverlays.set(filePath, content);
    this.fileOverlays.set(resolved, content);
  }

  public removeOverlay(filePath: string): void {
    const resolved = this.resolvePath(filePath, '.');
    this.fileOverlays.delete(filePath);
    this.fileOverlays.delete(resolved);
  }

  public readFile(filePath: string): string | null {
    if (this.fileOverlays.has(filePath)) {
      return this.fileOverlays.get(filePath)!;
    }
    const resolved = this.resolvePath(filePath, '.');
    if (this.fileOverlays.has(resolved)) {
      return this.fileOverlays.get(resolved)!;
    }
    try {
      const fsModule = this.getFs();
      if (fsModule && fsModule.existsSync(filePath) && !fsModule.statSync(filePath).isDirectory()) {
        return fsModule.readFileSync(filePath, 'utf-8');
      }
    } catch {
      // Treat unreadable/missing paths as absent
    }
    return null;
  }

  public fileExists(filePath: string): boolean {
    if (this.fileOverlays.has(filePath)) return true;
    const resolved = this.resolvePath(filePath, '.');
    if (this.fileOverlays.has(resolved)) return true;
    try {
      const fsModule = this.getFs();
      if (fsModule) {
        return fsModule.existsSync(filePath);
      }
    } catch {
      // Treat inaccessible paths as non-existent
    }
    return false;
  }

  public isDirectory(filePath: string): boolean {
    try {
      const fsModule = this.getFs();
      if (fsModule && fsModule.existsSync(filePath)) {
        return fsModule.statSync(filePath).isDirectory();
      }
    } catch {
      // Treat inaccessible paths as non-directories
    }
    return false;
  }

  public listFiles(dirPath: string): string[] {
    const fsMod = this.getFs();
    const pathMod = this.getPath();
    if (!fsMod || !pathMod) return [];
    const results: string[] = [];
    const skip = new Set(['node_modules', '.git', '.cache', 'dist']);

    const walk = (currentDir: string) => {
      let entries: any[];
      try {
        entries = fsMod.readdirSync(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (skip.has(entry.name)) continue;
        const abs = pathMod.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          results.push(abs);
        }
      }
    };

    if (this.isDirectory(dirPath)) {
      walk(dirPath);
    }
    return results.sort();
  }

  public resolvePath(basePath: string, relativePath: string): string {
    try {
      const pathModule = this.getPath();
      if (pathModule) {
        return pathModule.resolve(basePath, relativePath);
      }
    } catch {
      // Fall back to relative path when Node path module is unavailable
    }
    return relativePath;
  }

  public dirname(filePath: string): string {
    try {
      const pathModule = this.getPath();
      if (pathModule) {
        return pathModule.dirname(filePath);
      }
    } catch {
      // Fall back to '.' when Node path module is unavailable
    }
    return '.';
  }

  public getGlobalCacheDir(): string | null {
    if (this.customCacheDir) return this.customCacheDir;
    const pathMod = this.getPath();
    const osMod = this.getOs();
    if (!pathMod) return null;
    const envHome = typeof process !== 'undefined' ? process.env?.TYPELANG_HOME : undefined;
    if (envHome && envHome.trim()) {
      return pathMod.join(envHome.trim(), 'cache', 'git');
    }
    const home = osMod?.homedir?.() || process?.env?.HOME || process?.env?.USERPROFILE;
    if (!home) return null;
    return pathMod.join(home, '.typelang', 'cache', 'git');
  }

  public verifyIntegrity(dirPath: string, expectedIntegrity: string): { ok: boolean; actual?: string; reason?: string } {
    const fsMod = this.getFs();
    const pathMod = this.getPath();
    const cryptoMod = this.getCrypto();
    if (!fsMod || !pathMod || !cryptoMod) {
      return { ok: true };
    }
    try {
      const actual = computeDirectorySha256(fsMod, pathMod, cryptoMod, dirPath);
      if (actual === expectedIntegrity) {
        return { ok: true, actual };
      }
      return { ok: false, actual, reason: 'directory content hash mismatch' };
    } catch (err: any) {
      return { ok: false, reason: err?.message || String(err) };
    }
  }
}

/**
 * Deterministic canonical SHA-256 hash over a directory tree (ignoring `.git/`).
 * Shared cleanly with package manager & integrity checks.
 */
export function computeDirectorySha256(fsMod: any, pathMod: any, cryptoMod: any, rootDir: string): string {
  const hash = cryptoMod.createHash('sha256');
  const files: string[] = [];

  const walk = (dir: string, relPrefix: string) => {
    const entries = fsMod.readdirSync(dir, { withFileTypes: true })
      .sort((a: any, b: any) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === '.typelang-integrity') continue;
      const abs = pathMod.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };

  walk(rootDir, '');
  for (const rel of files) {
    hash.update(`file:${rel}\0`);
    hash.update(fsMod.readFileSync(pathMod.join(rootDir, rel)));
    hash.update('\0');
  }

  return `sha256-${hash.digest('hex')}`;
}
