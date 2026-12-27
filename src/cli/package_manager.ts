// ============================================================================
// TypeLang Package Manager (Git URL Resolution, Global Cache, Lockfile, Vendor)
// Runs strictly in Node.js CLI layer using safe argument-array subprocess calls.
// ============================================================================

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import {
  NodeSystemHost,
  computeDirectorySha256,
} from '../lang/workspace';
import {
  TypeLangManifest,
  TypeLangLockfile,
  LockedPackage,
  DependencySpec,
  LOCKFILE_FILENAME,
  findManifestInHost,
  parseLockfile,
  stringifyLockfile,
  parseGitDependencySpec,
  validateGitCloneUrl,
  validateSafeSubdir,
  upsertDependencyInManifestText,
  removeDependencyFromManifestText,
  collectReachableCanonicals,
} from '../lang/manifest';

export interface InstallOptions {
  cwd: string;
  packageSpec?: string;
  alias?: string;
  tag?: string;
  branch?: string;
  rev?: string;
  subdir?: string;
  vendor?: boolean;
  offline?: boolean;
  frozenLockfile?: boolean;
  verbose?: boolean;
  cacheDir?: string;
}

export interface InstalledPackageEvent {
  canonical: string;
  commit: string;
  integrity: string;
  status: 'cached' | 'fetched' | 'vendored' | 'verified';
  alias?: string;
}

export interface InstallResult {
  manifestPath: string;
  lockfilePath: string;
  events: InstalledPackageEvent[];
  lockfile: TypeLangLockfile;
  vendored: boolean;
}

const INTEGRITY_MARKER = '.typelang-integrity';

function runGit(args: string[], cwd?: string): string {
  try {
    return execFileSync('git', ['--no-pager', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    }).trim();
  } catch (err: any) {
    const stderr = (err?.stderr || err?.message || '').toString().trim();
    throw new Error(`git ${args[0]} failed: ${stderr}`);
  }
}

function resolveRemoteRefToCommit(
  cloneUrl: string,
  requestedRef?: { kind: 'tag' | 'branch' | 'rev' | 'auto'; value: string }
): string {
  const safeUrl = validateGitCloneUrl(cloneUrl);

  // Full 40-char SHA requested explicitly
  if (requestedRef && (requestedRef.kind === 'rev' || requestedRef.kind === 'auto') && /^[0-9a-f]{40}$/i.test(requestedRef.value)) {
    return requestedRef.value.toLowerCase();
  }

  // Exact ref resolution via ls-remote
  if (requestedRef && requestedRef.value) {
    const refVal = requestedRef.value;
    if (refVal.startsWith('-')) {
      throw new Error(`Rejected unsafe Git ref '${refVal}'.`);
    }

    if (requestedRef.kind === 'tag') {
      const out = runGit(['ls-remote', '--tags', '--refs', safeUrl, refVal]);
      const sha = out.split(/\s+/)[0];
      if (!sha) throw new Error(`Tag '${refVal}' not found in ${safeUrl}`);
      return sha.toLowerCase();
    }

    if (requestedRef.kind === 'branch') {
      const out = runGit(['ls-remote', '--heads', safeUrl, refVal]);
      const sha = out.split(/\s+/)[0];
      if (!sha) throw new Error(`Branch '${refVal}' not found in ${safeUrl}`);
      return sha.toLowerCase();
    }

    if (requestedRef.kind === 'auto') {
      // Probe tag first, then head, then exact ref
      const tagOut = runGit(['ls-remote', '--tags', '--refs', safeUrl, refVal]);
      const tagSha = tagOut.split(/\s+/)[0];
      if (tagSha) return tagSha.toLowerCase();

      const branchOut = runGit(['ls-remote', '--heads', safeUrl, refVal]);
      const branchSha = branchOut.split(/\s+/)[0];
      if (branchSha) return branchSha.toLowerCase();

      const anyOut = runGit(['ls-remote', safeUrl, refVal]);
      const anySha = anyOut.split(/\s+/)[0];
      if (anySha) return anySha.toLowerCase();
    }
  }

  // Default HEAD resolution (for default branch or abbreviated SHA verified later on checkout)
  const headOut = runGit(['ls-remote', safeUrl, 'HEAD']);
  const headSha = headOut.split(/\s+/)[0];
  if (!headSha) {
    // Fallback if HEAD is symbolic or missing: grab first branch ref
    const headsOut = runGit(['ls-remote', '--heads', safeUrl]);
    const firstSha = headsOut.split(/\s+/)[0];
    if (!firstSha) {
      throw new Error(`Could not resolve HEAD or any branch from remote Git repository '${safeUrl}'.`);
    }
    return firstSha.toLowerCase();
  }
  return headSha.toLowerCase();
}

function assertPathInside(parentDir: string, candidate: string, label: string): string {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidate);
  if (resolvedCandidate !== resolvedParent && !resolvedCandidate.startsWith(resolvedParent + path.sep)) {
    throw new Error(`Unsafe ${label} path traversal detected: '${candidate}' escapes '${parentDir}'.`);
  }
  return resolvedCandidate;
}

function copyDirectoryClean(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryClean(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function ensureCachedSnapshot(
  cacheRoot: string,
  canonical: string,
  cloneUrl: string,
  requestedRef: { kind: 'tag' | 'branch' | 'rev' | 'auto'; value: string } | undefined,
  lockedCommit?: string,
  expectedIntegrity?: string,
  offline = false
): {
  snapshotDir: string;
  commit: string;
  integrity: string;
  status: 'cached' | 'fetched' | 'verified';
} {
  const safeCanonicalSegments = canonical.split('/').filter(Boolean);
  if (safeCanonicalSegments.some(s => s === '.' || s === '..' || s.includes('\0'))) {
    throw new Error(`Invalid package path '${canonical}'.`);
  }

  let commit = lockedCommit;
  if (!commit) {
    if (offline) {
      throw new Error(
        `Offline mode: '${canonical}' has no locked commit SHA in ${LOCKFILE_FILENAME}.`
      );
    }
    commit = resolveRemoteRefToCommit(cloneUrl, requestedRef);
  }

  // Handle abbreviated commit SHA passed explicitly in `rev`
  const isShortSha = requestedRef?.kind === 'rev' && /^[0-9a-f]{7,39}$/i.test(requestedRef.value) && !lockedCommit;
  const commitDir = !isShortSha
    ? assertPathInside(cacheRoot, path.join(cacheRoot, ...safeCanonicalSegments, commit), 'cache snapshot')
    : null;

  if (commitDir && fs.existsSync(commitDir)) {
    const actualIntegrity = computeDirectorySha256(fs, path, crypto, commitDir);
    if (expectedIntegrity && actualIntegrity !== expectedIntegrity) {
      if (offline) {
        throw new Error(
          `Integrity check failed in offline mode for cached package '${canonical}@${commit.slice(0, 7)}'. Expected ${expectedIntegrity}, got ${actualIntegrity}.`
        );
      }
      // Re-fetch corrupted cache directory when online
      fs.rmSync(commitDir, { recursive: true, force: true });
    } else {
      return {
        snapshotDir: commitDir,
        commit,
        integrity: actualIntegrity,
        status: expectedIntegrity ? 'verified' : 'cached',
      };
    }
  }

  if (offline) {
    throw new Error(
      `Offline mode: snapshot for '${canonical}@${commit.slice(0, 7)}' is not present in global cache (${cacheRoot}).`
    );
  }

  const safeUrl = validateGitCloneUrl(cloneUrl);
  const stagingRoot = path.join(cacheRoot, '.staging');
  fs.mkdirSync(stagingRoot, { recursive: true });
  const tempCloneDir = fs.mkdtempSync(path.join(stagingRoot, 'git-'));

  try {
    runGit(['clone', '--quiet', safeUrl, tempCloneDir]);
    const targetRev = isShortSha ? requestedRef!.value : commit;
    if (targetRev.startsWith('-')) {
      throw new Error(`Rejected unsafe revision '${targetRev}'.`);
    }
    runGit(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', targetRev], tempCloneDir);
    const resolvedFullSha = runGit(['rev-parse', 'HEAD'], tempCloneDir).toLowerCase();

    const finalDir = assertPathInside(
      cacheRoot,
      path.join(cacheRoot, ...safeCanonicalSegments, resolvedFullSha),
      'cache snapshot'
    );

    const tempExportDir = fs.mkdtempSync(path.join(stagingRoot, 'snap-'));
    try {
      copyDirectoryClean(tempCloneDir, tempExportDir);
      const integrity = computeDirectorySha256(fs, path, crypto, tempExportDir);
      if (expectedIntegrity && integrity !== expectedIntegrity) {
        throw new Error(
          `Fetched package '${canonical}@${resolvedFullSha.slice(0, 7)}' failed lockfile integrity check! Expected ${expectedIntegrity}, got ${integrity}.`
        );
      }
      fs.writeFileSync(path.join(tempExportDir, INTEGRITY_MARKER), `${integrity}\n`, 'utf8');

      fs.mkdirSync(path.dirname(finalDir), { recursive: true });
      if (fs.existsSync(finalDir)) {
        fs.rmSync(finalDir, { recursive: true, force: true });
      }
      fs.renameSync(tempExportDir, finalDir);

      return {
        snapshotDir: finalDir,
        commit: resolvedFullSha,
        integrity,
        status: 'fetched',
      };
    } finally {
      if (fs.existsSync(tempExportDir)) {
        fs.rmSync(tempExportDir, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(tempCloneDir, { recursive: true, force: true });
  }
}

function buildDependencySpecFromInstallFlags(opts: InstallOptions): {
  spec: DependencySpec;
  defaultAlias: string;
  canonicalKey: string;
} {
  const pkgSpec = opts.packageSpec!.trim();
  const parsed = parseGitDependencySpec(pkgSpec);

  if (opts.tag || opts.branch || opts.rev || opts.subdir) {
    const table: any = {
      git: pkgSpec.split(/[@#]/)[0],
    };
    if (opts.tag) table.tag = opts.tag;
    if (opts.branch) table.branch = opts.branch;
    if (opts.rev) table.rev = opts.rev;
    if (opts.subdir) table.subdir = validateSafeSubdir(opts.subdir);
    return {
      spec: table,
      defaultAlias: parsed.defaultAlias,
      canonicalKey: parsed.canonicalKey,
    };
  }

  return {
    spec: pkgSpec,
    defaultAlias: parsed.defaultAlias,
    canonicalKey: parsed.canonicalKey,
  };
}

export async function installProjectDependencies(opts: InstallOptions): Promise<InstallResult> {
  const host = new NodeSystemHost(undefined, undefined, opts.cacheDir);
  const manifestRes = findManifestInHost(host, opts.cwd);

  if (!manifestRes) {
    throw new Error(
      `No project manifest found in '${opts.cwd}'. Run \`typelang init\` first to create typelang.toml or typelang.jsonc.`
    );
  }

  const rootDir = manifestRes.rootDir;
  const lockfilePath = path.join(rootDir, LOCKFILE_FILENAME);
  const existingLockfile: TypeLangLockfile = fs.existsSync(lockfilePath)
    ? parseLockfile(fs.readFileSync(lockfilePath, 'utf8'))
    : { version: 1, packages: {} };

  if (opts.frozenLockfile && opts.packageSpec) {
    throw new Error('Cannot add a new dependency when `--frozen-lockfile` is enabled.');
  }

  let manifest: TypeLangManifest = manifestRes.manifest;
  let manifestText = manifestRes.rawText;
  let pendingManifestWrite: string | null = null;

  if (opts.packageSpec) {
    const { spec, defaultAlias } = buildDependencySpecFromInstallFlags(opts);
    const aliasName = (opts.alias && opts.alias.trim()) || defaultAlias;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(aliasName)) {
      throw new Error(`Invalid dependency alias name '${aliasName}'. Must be a valid TypeLang identifier.`);
    }
    pendingManifestWrite = upsertDependencyInManifestText(
      manifestText,
      manifestRes.format,
      aliasName,
      spec
    );
    manifest = {
      ...manifest,
      dependencies: {
        ...(manifest.dependencies || {}),
        [aliasName]: spec,
      },
    };
  }

  const cacheRoot = host.getGlobalCacheDir();
  if (!cacheRoot) {
    throw new Error('Unable to determine global TypeLang cache directory (~/.typelang/cache/git).');
  }

  const useVendor = Boolean(opts.vendor || manifest.vendor);
  const vendorRoot = path.join(rootDir, 'vendor');
  const nextPackages: Record<string, LockedPackage> = {};
  const events: InstalledPackageEvent[] = [];
  const visitedCanonicals = new Set<string>();

  const resolveDepsRecursive = (
    deps: Record<string, DependencySpec> | undefined,
    parentAlias?: string
  ) => {
    if (!deps) return;
    for (const [alias, spec] of Object.entries(deps)) {
      const parsed = parseGitDependencySpec(spec);
      const canonical = parsed.canonicalKey;
      const requestedRefLabel = parsed.requestedRef?.value;

      if (visitedCanonicals.has(canonical)) continue;
      visitedCanonicals.add(canonical);

      const priorLocked = existingLockfile.packages[canonical];
      const matchesPriorLock = Boolean(
        priorLocked &&
        (!requestedRefLabel ||
          priorLocked.requestedRef === requestedRefLabel ||
          priorLocked.commit.startsWith(requestedRefLabel.toLowerCase()))
      );

      if (opts.frozenLockfile && !matchesPriorLock) {
        throw new Error(
          `Frozen lockfile mismatch for '${alias}' (${canonical}). Update ${LOCKFILE_FILENAME} locally with \`typelang install\`.`
        );
      }

      // Check local vendor/ first in offline mode
      const vendoredPkgDir = assertPathInside(vendorRoot, path.join(vendorRoot, ...canonical.split('/')), 'vendor dir');
      let resolvedDir = '';
      let resolvedCommit = '';
      let resolvedIntegrity = '';
      let eventStatus: InstalledPackageEvent['status'] = 'cached';

      if (opts.offline && priorLocked && fs.existsSync(vendoredPkgDir)) {
        const vendoredIntegrity = computeDirectorySha256(fs, path, crypto, vendoredPkgDir);
        if (vendoredIntegrity !== priorLocked.integrity) {
          throw new Error(
            `Integrity mismatch for vendored package '${canonical}'. Expected ${priorLocked.integrity}, got ${vendoredIntegrity}.`
          );
        }
        resolvedDir = vendoredPkgDir;
        resolvedCommit = priorLocked.commit;
        resolvedIntegrity = vendoredIntegrity;
        eventStatus = 'verified';
      } else {
        const snap = ensureCachedSnapshot(
          cacheRoot,
          canonical,
          parsed.cloneUrl,
          parsed.requestedRef,
          matchesPriorLock ? priorLocked.commit : undefined,
          matchesPriorLock ? priorLocked.integrity : undefined,
          Boolean(opts.offline)
        );
        resolvedDir = snap.snapshotDir;
        resolvedCommit = snap.commit;
        resolvedIntegrity = snap.integrity;
        eventStatus = snap.status;
      }

      if (useVendor) {
        if (resolvedDir !== vendoredPkgDir) {
          if (fs.existsSync(vendoredPkgDir)) {
            fs.rmSync(vendoredPkgDir, { recursive: true, force: true });
          }
          copyDirectoryClean(resolvedDir, vendoredPkgDir);
          fs.writeFileSync(path.join(vendoredPkgDir, INTEGRITY_MARKER), `${resolvedIntegrity}\n`, 'utf8');
        }
        eventStatus = 'vendored';
      }

      // Read transitive dependencies inside package root (or its subdir)
      const depSubRoot = parsed.subdir
        ? assertPathInside(resolvedDir, path.join(resolvedDir, parsed.subdir), 'subdir')
        : resolvedDir;
      const depHost = new NodeSystemHost(undefined, undefined, cacheRoot);
      const transitiveDepsMap: Record<string, string> = {};
      let nestedManifest: TypeLangManifest | undefined;
      try {
        const nestedRes = findManifestInHost(depHost, depSubRoot);
        if (nestedRes && assertPathInside(depSubRoot, nestedRes.filePath, 'dependency manifest')) {
          nestedManifest = nestedRes.manifest;
        }
      } catch {
        // Ignore non-TypeLang repo manifest unless malformed
      }

      if (nestedManifest?.dependencies) {
        for (const [subAlias, subSpec] of Object.entries(nestedManifest.dependencies)) {
          const subParsed = parseGitDependencySpec(subSpec);
          transitiveDepsMap[subAlias] = subParsed.canonicalKey;
        }
      }

      nextPackages[canonical] = {
        canonical,
        url: parsed.cloneUrl,
        requestedRef: requestedRefLabel,
        commit: resolvedCommit,
        subdir: parsed.subdir,
        integrity: resolvedIntegrity,
        dependencies: Object.keys(transitiveDepsMap).length > 0 ? transitiveDepsMap : undefined,
      };

      events.push({
        canonical,
        commit: resolvedCommit,
        integrity: resolvedIntegrity,
        status: eventStatus,
        alias: parentAlias ? undefined : alias,
      });

      if (nestedManifest?.dependencies) {
        resolveDepsRecursive(nestedManifest.dependencies, alias);
      }
    }
  };

  resolveDepsRecursive(manifest.dependencies);

  const nextLockfile: TypeLangLockfile = {
    version: 1,
    packages: nextPackages,
  };

  // Persist manifest only after all dependency specs and downloads succeed
  if (pendingManifestWrite !== null) {
    fs.writeFileSync(manifestRes.filePath, pendingManifestWrite, 'utf8');
  }

  if (!opts.frozenLockfile) {
    fs.writeFileSync(lockfilePath, stringifyLockfile(nextLockfile), 'utf8');
  }

  return {
    manifestPath: manifestRes.filePath,
    lockfilePath,
    events,
    lockfile: nextLockfile,
    vendored: useVendor,
  };
}

export interface UpdateOptions {
  cwd: string;
  targets?: string[];
  vendor?: boolean;
  verbose?: boolean;
  cacheDir?: string;
}

export interface UpdatedPackageEvent {
  alias?: string;
  canonical: string;
  oldCommit?: string;
  newCommit: string;
  integrity: string;
  status: 'updated' | 'up-to-date' | 'added';
}

export interface UpdateResult {
  manifestPath: string;
  lockfilePath: string;
  events: UpdatedPackageEvent[];
  lockfile: TypeLangLockfile;
  vendored: boolean;
}

export interface RemoveOptions {
  cwd: string;
  target: string;
  prune?: boolean;
  cacheDir?: string;
}

export interface RemoveResult {
  manifestPath: string;
  lockfilePath: string;
  removedAlias: string;
  removedCanonical?: string;
  prunedCanonicals: string[];
}

export interface OutdatedPackageEntry {
  alias: string;
  canonical: string;
  requestedRef?: string;
  lockedCommit?: string;
  latestCommit?: string;
  status: 'up-to-date' | 'outdated' | 'unlocked' | 'error';
  error?: string;
}

export interface OutdatedResult {
  manifestPath: string;
  entries: OutdatedPackageEntry[];
}

function pruneUnreferencedVendorDirs(vendorRoot: string, keepCanonicals: Set<string>): void {
  if (!fs.existsSync(vendorRoot)) return;
  const walk = (dir: string, relPrefix: string): boolean => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let hasKeptChild = false;
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (keepCanonicals.has(rel)) {
        hasKeptChild = true;
        continue;
      }
      if (entry.isDirectory()) {
        const subKept = walk(abs, rel);
        if (!subKept) {
          fs.rmSync(abs, { recursive: true, force: true });
        } else {
          hasKeptChild = true;
        }
      }
    }
    return hasKeptChild;
  };
  walk(vendorRoot, '');
}

export async function updateProjectDependencies(opts: UpdateOptions): Promise<UpdateResult> {
  const host = new NodeSystemHost(undefined, undefined, opts.cacheDir);
  const manifestRes = findManifestInHost(host, opts.cwd);
  if (!manifestRes) {
    throw new Error(
      `No project manifest found in '${opts.cwd}'. Run \`typelang init\` first to create typelang.toml or typelang.jsonc.`
    );
  }

  const rootDir = manifestRes.rootDir;
  const lockfilePath = path.join(rootDir, LOCKFILE_FILENAME);
  const oldLockfile: TypeLangLockfile = fs.existsSync(lockfilePath)
    ? parseLockfile(fs.readFileSync(lockfilePath, 'utf8'))
    : { version: 1, packages: {} };

  const manifest = manifestRes.manifest;
  const deps = manifest.dependencies || {};
  const targetFilter = opts.targets && opts.targets.length > 0 ? new Set(opts.targets) : null;

  // Determine which canonical packages should have their lock entry refreshed
  const refreshCanonicals = new Set<string>();
  const aliasByCanonical = new Map<string, string>();
  for (const [alias, spec] of Object.entries(deps)) {
    const parsed = parseGitDependencySpec(spec);
    aliasByCanonical.set(parsed.canonicalKey, alias);
    if (!targetFilter || targetFilter.has(alias) || targetFilter.has(parsed.canonicalKey)) {
      refreshCanonicals.add(parsed.canonicalKey);
    }
  }

  if (targetFilter && refreshCanonicals.size === 0) {
    throw new Error(`No matching declared dependency found for: ${Array.from(targetFilter).join(', ')}`);
  }

  // Temporarily remove target canonicals from lockfile so install re-resolves remote refs cleanly
  const seedLock: TypeLangLockfile = {
    version: 1,
    packages: Object.fromEntries(
      Object.entries(oldLockfile.packages).filter(([k]) => !refreshCanonicals.has(k))
    ),
  };
  if (fs.existsSync(lockfilePath)) {
    fs.writeFileSync(lockfilePath, stringifyLockfile(seedLock), 'utf8');
  }

  let installRes: InstallResult;
  try {
    installRes = await installProjectDependencies({
      cwd: rootDir,
      vendor: opts.vendor,
      verbose: opts.verbose,
      cacheDir: opts.cacheDir,
    });
  } catch (err) {
    // Restore original lockfile on network/resolution error
    if (Object.keys(oldLockfile.packages).length > 0) {
      fs.writeFileSync(lockfilePath, stringifyLockfile(oldLockfile), 'utf8');
    }
    throw err;
  }

  const events: UpdatedPackageEvent[] = Object.values(installRes.lockfile.packages).map(pkg => {
    const prev = oldLockfile.packages[pkg.canonical];
    const status: UpdatedPackageEvent['status'] = !prev
      ? 'added'
      : prev.commit !== pkg.commit
      ? 'updated'
      : 'up-to-date';
    return {
      alias: aliasByCanonical.get(pkg.canonical),
      canonical: pkg.canonical,
      oldCommit: prev?.commit,
      newCommit: pkg.commit,
      integrity: pkg.integrity,
      status,
    };
  });

  if (installRes.vendored) {
    const reachable = collectReachableCanonicals(manifest, installRes.lockfile);
    pruneUnreferencedVendorDirs(path.join(rootDir, 'vendor'), reachable);
  }

  return {
    manifestPath: installRes.manifestPath,
    lockfilePath: installRes.lockfilePath,
    events,
    lockfile: installRes.lockfile,
    vendored: installRes.vendored,
  };
}

export async function removeProjectDependency(opts: RemoveOptions): Promise<RemoveResult> {
  const host = new NodeSystemHost(undefined, undefined, opts.cacheDir);
  const manifestRes = findManifestInHost(host, opts.cwd);
  if (!manifestRes) {
    throw new Error(
      `No project manifest found in '${opts.cwd}'. Run \`typelang init\` first to create typelang.toml or typelang.jsonc.`
    );
  }

  const { updatedText, removedAlias, removedSpec } = removeDependencyFromManifestText(
    manifestRes.rawText,
    manifestRes.format,
    opts.target
  );

  let removedCanonical: string | undefined;
  try {
    removedCanonical = parseGitDependencySpec(removedSpec).canonicalKey;
  } catch {
    removedCanonical = undefined;
  }

  fs.writeFileSync(manifestRes.filePath, updatedText, 'utf8');

  const rootDir = manifestRes.rootDir;
  const lockfilePath = path.join(rootDir, LOCKFILE_FILENAME);
  const prunedCanonicals: string[] = [];

  if (opts.prune !== false && fs.existsSync(lockfilePath)) {
    const lockfile = parseLockfile(fs.readFileSync(lockfilePath, 'utf8'));
    const nextManifest: TypeLangManifest = {
      ...manifestRes.manifest,
      dependencies: Object.fromEntries(
        Object.entries(manifestRes.manifest.dependencies || {}).filter(([k]) => k !== removedAlias)
      ),
    };
    const reachable = collectReachableCanonicals(nextManifest, lockfile);
    const nextPackages: Record<string, LockedPackage> = {};
    for (const [k, pkg] of Object.entries(lockfile.packages)) {
      if (reachable.has(k)) {
        nextPackages[k] = pkg;
      } else {
        prunedCanonicals.push(k);
      }
    }
    fs.writeFileSync(lockfilePath, stringifyLockfile({ version: 1, packages: nextPackages }), 'utf8');
    pruneUnreferencedVendorDirs(path.join(rootDir, 'vendor'), reachable);
  }

  return {
    manifestPath: manifestRes.filePath,
    lockfilePath,
    removedAlias,
    removedCanonical,
    prunedCanonicals,
  };
}

export async function checkOutdatedDependencies(opts: {
  cwd: string;
  cacheDir?: string;
}): Promise<OutdatedResult> {
  const host = new NodeSystemHost(undefined, undefined, opts.cacheDir);
  const manifestRes = findManifestInHost(host, opts.cwd);
  if (!manifestRes) {
    throw new Error(
      `No project manifest found in '${opts.cwd}'. Run \`typelang init\` first to create typelang.toml or typelang.jsonc.`
    );
  }

  const rootDir = manifestRes.rootDir;
  const lockfilePath = path.join(rootDir, LOCKFILE_FILENAME);
  const lockfile: TypeLangLockfile = fs.existsSync(lockfilePath)
    ? parseLockfile(fs.readFileSync(lockfilePath, 'utf8'))
    : { version: 1, packages: {} };

  const entries: OutdatedPackageEntry[] = [];
  for (const [alias, spec] of Object.entries(manifestRes.manifest.dependencies || {})) {
    const parsed = parseGitDependencySpec(spec);
    const locked = lockfile.packages[parsed.canonicalKey];
    try {
      const latestCommit = resolveRemoteRefToCommit(parsed.cloneUrl, parsed.requestedRef);
      const status: OutdatedPackageEntry['status'] = !locked
        ? 'unlocked'
        : locked.commit === latestCommit
        ? 'up-to-date'
        : 'outdated';
      entries.push({
        alias,
        canonical: parsed.canonicalKey,
        requestedRef: parsed.requestedRef?.value,
        lockedCommit: locked?.commit,
        latestCommit,
        status,
      });
    } catch (err: any) {
      entries.push({
        alias,
        canonical: parsed.canonicalKey,
        requestedRef: parsed.requestedRef?.value,
        lockedCommit: locked?.commit,
        status: 'error',
        error: err?.message || String(err),
      });
    }
  }

  return {
    manifestPath: manifestRes.filePath,
    entries,
  };
}
