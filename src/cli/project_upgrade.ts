// ============================================================================
// TypeLang CLI - Project Version Updater, Compatibility Analyzer & --explain
// Node.js only (never imported by browser bundles).
// ============================================================================

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import {
  LOCKFILE_FILENAME,
  MANIFEST_FILENAMES,
  ManifestLoadResult,
  TYPELANG_VERSION_FILENAME,
  findManifestInHost,
  parseGitDependencySpec,
  parseLockfile,
} from '../lang/manifest';
import { TYPELANG_VERSION } from '../lang/version';
import { Diagnostic } from '../lang/types';
import { NodeSystemHost } from '../lang/workspace';
import { compileCliProject } from './project';
import {
  ProjectPinResult,
  RemoteReleaseInfo,
  compareSemver,
  getManagedActiveVersion,
  getVersionsDir,
  isVersionInstalled,
  parseSemver,
  pinProjectVersion,
  readInstallRecord,
  resolveProjectPin,
} from './version_manager';
import { icons } from './terminal';

export type UpgradeIssueCode =
  | 'TLU001' // Dotfile vs manifest pin conflict
  | 'TLU002' // Invalid semver pin syntax
  | 'TLU003' // Unpinned project manifest
  | 'TLU004' // Project pin differs from active compiler
  | 'TLU005' // Target version is not installed locally
  | 'TLU006' // Project/compiler downgrade warning
  | 'TLU007' // Major version transition warning
  | 'TLU008' // Missing or stale typelang.lock for dependencies
  | 'TLU009' // Missing native/wasm compiler artifacts for graphics/native usage
  | 'TLU010' // Manifest parse failure or missing entrypoint
  | 'TLU011'; // Project source compile/typecheck diagnostics

export interface UpgradeIssueExplain {
  why: string;
  details: string;
  steps: string[];
}

export interface ProjectUpgradeIssue {
  code: UpgradeIssueCode;
  severity: 'error' | 'warning' | 'info';
  title: string;
  summary: string;
  file?: string;
  line?: number;
  col?: number;
  fixCommand?: string;
  explain: UpgradeIssueExplain;
}

export interface ProjectCompatibilityReport {
  inProject: boolean;
  projectRoot: string | null;
  manifestPath: string | null;
  dotfilePath: string | null;
  pin: ProjectPinResult;
  activeCompilerVersion: string;
  currentProjectPin: string | null;
  targetVersion: string;
  filesChecked: number;
  sourcesCompiled: boolean;
  compileDiagnostics: Diagnostic[];
  issues: ProjectUpgradeIssue[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
  releaseHighlights: string[];
}

export interface UpgradeIssueReferenceEntry {
  code: UpgradeIssueCode;
  title: string;
  severity: 'error' | 'warning' | 'info';
  why: string;
  howToFix: string[];
}

export const UPGRADE_ISSUE_DOCS: Record<UpgradeIssueCode, UpgradeIssueReferenceEntry> = {
  TLU001: {
    code: 'TLU001',
    title: 'Conflicting project version pins (.typelang-version vs manifest)',
    severity: 'warning',
    why: 'Both `.typelang-version` and the project manifest declare a TypeLang version, and they disagree. `.typelang-version` always overrides the manifest locally, which causes CI or collaborators to run a different compiler version.',
    howToFix: [
      'Run `typelang upgrade --pin --sync-pins` (or `typelang upgrade --project`) to align both files.',
      'Or delete `.typelang-version` if the team standardizes on `typelang.toml` / `typelang.jsonc`.',
    ],
  },
  TLU002: {
    code: 'TLU002',
    title: 'Invalid version pin syntax',
    severity: 'error',
    why: 'A version pin must be a valid semantic version (for example `0.10.0` or `1.0.0-rc.1`). Ranges (`^0.9`) or invalid strings prevent reproducible toolchain resolution.',
    howToFix: [
      'Fix the version string in `.typelang-version` or manifest `typelang` field to `MAJOR.MINOR.PATCH`.',
      'Or run `typelang upgrade <version> --pin` to overwrite the malformed pin cleanly.',
    ],
  },
  TLU003: {
    code: 'TLU003',
    title: 'Project manifest does not pin a TypeLang version',
    severity: 'info',
    why: 'Without a `typelang` field in the manifest (or `.typelang-version`), TypeLang uses whichever global compiler version is active, which may drift over time or fail on newer/older language syntax.',
    howToFix: [
      'Run `typelang upgrade --pin` or `typelang use --pin` to record the tested compiler version.',
    ],
  },
  TLU004: {
    code: 'TLU004',
    title: 'Project pin differs from active TypeLang compiler',
    severity: 'warning',
    why: 'Your active compiler version does not match what the project specifies. Running commands with `TYPELANG_STRICT_VERSION=1` will fail, and non-strict runs may emit unexpected behavior.',
    howToFix: [
      'Switch/install the project compiler: `typelang use project --install`.',
      'Or bump the project pin after verifying compatibility: `typelang upgrade <active-ver> --pin`.',
    ],
  },
  TLU005: {
    code: 'TLU005',
    title: 'Target version is not installed locally',
    severity: 'warning',
    why: 'Pinning a project to a compiler version that is not cached in `$TYPELANG_HOME` means `typelang use project` or strict CI environments cannot immediately invoke that toolchain locally.',
    howToFix: [
      'Install and activate the release: `typelang upgrade <version>`.',
    ],
  },
  TLU006: {
    code: 'TLU006',
    title: 'Downgrading compiler or project version',
    severity: 'warning',
    why: 'Moving to an older TypeLang version can re-introduce older codegen limitations or lack newer stdlib modules, runtime helpers, or syntax forms used by your codebase.',
    howToFix: [
      'Run `typelang check` cleanly against your project after switching.',
      'Audit release notes and lockfiles for any features introduced after the target version.',
    ],
  },
  TLU007: {
    code: 'TLU007',
    title: 'Major version jump detected',
    severity: 'warning',
    why: 'Crossing a major (or `0.x -> 1.0`) version boundary may include syntax, Core IR, module resolution, or stdlib breaking changes.',
    howToFix: [
      'Review breaking changes in the release notes.',
      'Run `typelang upgrade --project --explain` and resolve reported type/syntax diagnostics.',
    ],
  },
  TLU008: {
    code: 'TLU008',
    title: 'Missing or out-of-sync typelang.lock for dependencies',
    severity: 'warning',
    why: 'The manifest declares external dependencies, but `typelang.lock` is missing, malformed, or lacks entries for every declared dependency. Upgrading compilers alongside unlocked deps makes issues harder to isolate.',
    howToFix: [
      'Run `typelang install` to populate/verify `typelang.lock` before or after upgrading.',
    ],
  },
  TLU009: {
    code: 'TLU009',
    title: 'Missing native/WebAssembly artifacts for project requirements',
    severity: 'warning',
    why: 'Project sources use native/graphics features (such as `Raylib` or `ImGui`), but the target compiler version only has the base CLI bundle installed locally (or the target release lacks the optional native/WASM artifacts).',
    howToFix: [
      'Install optional artifacts: `typelang upgrade <version> --native --wasm`.',
      'Ensure system `clang` (and SDL2 for headless/native windows if needed) is available on PATH.',
    ],
  },
  TLU010: {
    code: 'TLU010',
    title: 'Manifest error or missing entrypoint',
    severity: 'error',
    why: 'The project manifest could not be parsed cleanly or points to a missing entry file, preventing pre-upgrade typechecking.',
    howToFix: [
      'Fix the syntax error in `typelang.toml` / `typelang.jsonc` / `typelang.json`, or update the `entry` path.',
    ],
  },
  TLU011: {
    code: 'TLU011',
    title: 'Project compilation or typecheck diagnostics found',
    severity: 'error',
    why: 'Source files in the project currently produce compiler errors or warnings. Resolving or inspecting them before/after changing versions confirms whether an issue stems from your code or a compiler transition.',
    howToFix: [
      'Run `typelang check --no-cache` to view full source-annotated Ariadne diagnostics.',
      'Address reported type, syntax, or module errors before finalizing the version pin.',
    ],
  },
};

export function lookupExplainTopic(rawCode: string): UpgradeIssueReferenceEntry[] {
  const cleaned = rawCode.trim().toUpperCase();
  if (!cleaned || cleaned === 'ALL') {
    return Object.values(UPGRADE_ISSUE_DOCS);
  }
  const normalized = cleaned.startsWith('TLU') ? cleaned : `TLU${cleaned.padStart(3, '0')}`;
  const doc = UPGRADE_ISSUE_DOCS[normalized as UpgradeIssueCode];
  return doc ? [doc] : [];
}

function findManifestFileUpwards(startDir: string): string | null {
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 64; depth++) {
    for (const fname of MANIFEST_FILENAMES) {
      const candidate = path.join(cur, fname);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function explainDiagnosticCategory(diag: Diagnostic): string {
  const cat = (diag.category || '').toLowerCase();
  if (cat.includes('unification') || cat.includes('type mismatch')) {
    return 'A value type does not match what the expression, annotation, or function signature expects.';
  }
  if (cat.includes('undefined')) {
    return 'An identifier, module export, or type is referenced before being declared or imported in scope.';
  }
  if (cat.includes('immutability')) {
    return 'Variables declared with `let` are immutable by default; rebinding requires `let mut`.';
  }
  if (cat.includes('syntax') || cat.includes('parse') || cat.includes('lex')) {
    return 'The parser encountered an unexpected token, delimiter, or malformed construct.';
  }
  if (cat.includes('circular')) {
    return 'Two or more modules import each other in a cycle, which TypeLang forbids.';
  }
  if (cat.includes('privacy')) {
    return 'A non-exported (`private`) symbol was accessed outside its defining module.';
  }
  return diag.hint || 'Review the highlighted span and type signatures with `typelang check`.';
}

export function extractReleaseHighlights(notes?: string): string[] {
  if (!notes) return [];
  const lines = notes.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const interesting = lines.filter(l =>
    /break|deprecat|remov|chang|fix|feat|upgrad|migrat|native|wasm|imgui|raylib/i.test(l)
  );
  const chosen = (interesting.length > 0 ? interesting : lines).slice(0, 5);
  return chosen.map(l => l.replace(/^[-*•]\s*/, ''));
}

export function analyzeProjectCompatibility(
  cwd: string,
  options: {
    targetVersion?: string;
    targetRelease?: RemoteReleaseInfo;
    checkSources?: boolean;
  } = {}
): ProjectCompatibilityReport {
  const activeCompilerVersion = getManagedActiveVersion() || TYPELANG_VERSION;
  const host = new NodeSystemHost(fs, path);
  const pin = resolveProjectPin(cwd);

  let manifestResult: ManifestLoadResult | null = null;
  let manifestParseError: { filePath: string; message: string } | null = null;
  const discoveredManifestPath = findManifestFileUpwards(cwd);

  if (discoveredManifestPath) {
    try {
      manifestResult = findManifestInHost(host, path.dirname(discoveredManifestPath));
    } catch (err: any) {
      manifestParseError = {
        filePath: discoveredManifestPath,
        message: err?.message || String(err),
      };
    }
  }

  const projectRoot =
    manifestResult?.rootDir ||
    (manifestParseError ? path.dirname(manifestParseError.filePath) : null) ||
    (pin.active ? path.dirname(pin.active.filePath) : null);
  const manifestPath = manifestResult?.filePath || manifestParseError?.filePath || null;
  const dotfilePath = pin.dotfile?.filePath || (projectRoot && fs.existsSync(path.join(projectRoot, TYPELANG_VERSION_FILENAME))
    ? path.join(projectRoot, TYPELANG_VERSION_FILENAME)
    : null);

  const currentProjectPin = pin.active?.version ?? null;
  const targetVersion = options.targetVersion || currentProjectPin || activeCompilerVersion;
  const inProject = Boolean(projectRoot);
  const issues: ProjectUpgradeIssue[] = [];

  if (!inProject) {
    return {
      inProject: false,
      projectRoot: null,
      manifestPath: null,
      dotfilePath: null,
      pin,
      activeCompilerVersion,
      currentProjectPin: null,
      targetVersion,
      filesChecked: 0,
      sourcesCompiled: false,
      compileDiagnostics: [],
      issues,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      releaseHighlights: extractReleaseHighlights(options.targetRelease?.notes),
    };
  }

  // 1. TLU010: Manifest parse failure
  if (manifestParseError) {
    const rel = path.relative(cwd, manifestParseError.filePath) || path.basename(manifestParseError.filePath);
    issues.push({
      code: 'TLU010',
      severity: 'error',
      title: `Failed to parse manifest '${rel}'`,
      summary: manifestParseError.message,
      file: rel,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU010.why,
        details: `Parser reported: ${manifestParseError.message}`,
        steps: UPGRADE_ISSUE_DOCS.TLU010.howToFix,
      },
    });
  }

  // 2. TLU002: Invalid semver in dotfile or manifest
  if (pin.dotfile?.error) {
    const rel = path.relative(cwd, pin.dotfile.filePath) || path.basename(pin.dotfile.filePath);
    issues.push({
      code: 'TLU002',
      severity: 'error',
      title: `Invalid version pin in ${rel}`,
      summary: pin.dotfile.error,
      file: rel,
      fixCommand: `typelang upgrade ${targetVersion} --pin --dotfile`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU002.why,
        details: `Found '${pin.dotfile.rawValue || '<empty>'}' in ${rel}.`,
        steps: UPGRADE_ISSUE_DOCS.TLU002.howToFix,
      },
    });
  }
  if (pin.manifest?.error) {
    const rel = path.relative(cwd, pin.manifest.filePath) || path.basename(pin.manifest.filePath);
    issues.push({
      code: 'TLU002',
      severity: 'error',
      title: `Invalid \`typelang\` pin in ${rel}`,
      summary: pin.manifest.error,
      file: rel,
      fixCommand: `typelang upgrade ${targetVersion} --pin --manifest`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU002.why,
        details: `Found '${pin.manifest.rawValue}' in ${rel}.`,
        steps: UPGRADE_ISSUE_DOCS.TLU002.howToFix,
      },
    });
  }

  // 3. TLU001: Pin conflict between .typelang-version and manifest
  if (pin.conflict && pin.dotfile?.version && pin.manifest?.version) {
    const relDot = path.relative(cwd, pin.dotfile.filePath) || path.basename(pin.dotfile.filePath);
    const relMan = path.relative(cwd, pin.manifest.filePath) || path.basename(pin.manifest.filePath);
    issues.push({
      code: 'TLU001',
      severity: 'warning',
      title: `Pin conflict between ${relDot} and ${relMan}`,
      summary: `${relDot} pins v${pin.dotfile.version}, while ${relMan} pins v${pin.manifest.version} (.typelang-version takes precedence).`,
      file: relDot,
      fixCommand: `typelang upgrade ${targetVersion} --pin --sync-pins`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU001.why,
        details: `Active commands currently resolve v${pin.dotfile.version} from ${relDot}, ignoring v${pin.manifest.version} in ${relMan}.`,
        steps: [
          `Sync both files to v${targetVersion}: \`typelang upgrade ${targetVersion} --pin --sync-pins\``,
          `Or remove ${relDot} if you only want ${relMan} tracked in Git.`,
        ],
      },
    });
  }

  // 4. TLU003: Unpinned manifest
  if (manifestResult && !manifestResult.manifest.typelang && !pin.dotfile) {
    const rel = path.relative(cwd, manifestResult.filePath) || manifestResult.filename;
    issues.push({
      code: 'TLU003',
      severity: 'info',
      title: `${rel} has no \`typelang\` compiler pin`,
      summary: `Add \`typelang = "${targetVersion}"\` to lock toolchain behavior across machines and CI.`,
      file: rel,
      fixCommand: `typelang upgrade ${targetVersion} --pin`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU003.why,
        details: `${rel} currently allows any globally active TypeLang compiler version.`,
        steps: [
          `Pin this project to v${targetVersion}: \`typelang upgrade ${targetVersion} --pin\`.`,
        ],
      },
    });
  }

  // 5. TLU004 & TLU005: Compiler pin mismatch & availability
  if (currentProjectPin && currentProjectPin !== activeCompilerVersion && targetVersion === currentProjectPin) {
    issues.push({
      code: 'TLU004',
      severity: 'warning',
      title: `Active compiler (v${activeCompilerVersion}) mismatches project pin (v${currentProjectPin})`,
      summary: `Project expects v${currentProjectPin}, while currently active compiler is v${activeCompilerVersion}.`,
      fixCommand: isVersionInstalled(currentProjectPin)
        ? `typelang use ${currentProjectPin}`
        : `typelang upgrade ${currentProjectPin}`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU004.why,
        details: `Current active/bundled compiler is v${activeCompilerVersion}, whereas the project pin resolves to v${currentProjectPin}.`,
        steps: [
          `Install/activate the pinned version: \`typelang use ${currentProjectPin} --install\``,
          `Or update the project pin to match v${activeCompilerVersion}: \`typelang upgrade ${activeCompilerVersion} --pin\`.`,
        ],
      },
    });
  }

  if (targetVersion !== activeCompilerVersion && !isVersionInstalled(targetVersion)) {
    issues.push({
      code: 'TLU005',
      severity: 'warning',
      title: `Target version v${targetVersion} is not installed locally`,
      summary: `Version v${targetVersion} is not cached in $TYPELANG_HOME yet.`,
      fixCommand: `typelang upgrade ${targetVersion}`,
      explain: {
        why: UPGRADE_ISSUE_DOCS.TLU005.why,
        details: `Running \`typelang use project\` or \`TYPELANG_STRICT_VERSION=1\` requires v${targetVersion} to be present locally.`,
        steps: [`Install it with \`typelang upgrade ${targetVersion}\`.`],
      },
    });
  }

  // 6. TLU006 & TLU007: Downgrade or Major Jump vs baseline (current pin or active compiler)
  const baseline = currentProjectPin || activeCompilerVersion;
  if (targetVersion !== baseline) {
    const cmp = compareSemver(targetVersion, baseline);
    const oldSv = parseSemver(baseline);
    const newSv = parseSemver(targetVersion);
    if (cmp < 0) {
      issues.push({
        code: 'TLU006',
        severity: 'warning',
        title: `Downgrade from v${baseline} -> v${targetVersion}`,
        summary: `Target version v${targetVersion} is older than current ${currentProjectPin ? 'project pin' : 'compiler'} v${baseline}.`,
        fixCommand: 'typelang check --no-cache',
        explain: {
          why: UPGRADE_ISSUE_DOCS.TLU006.why,
          details: `Features, stdlib APIs, or bugfixes added between v${targetVersion} and v${baseline} may not exist in v${targetVersion}.`,
          steps: UPGRADE_ISSUE_DOCS.TLU006.howToFix,
        },
      });
    } else if (oldSv && newSv && newSv.major !== oldSv.major) {
      issues.push({
        code: 'TLU007',
        severity: 'warning',
        title: `Major version upgrade v${baseline} -> v${targetVersion}`,
        summary: `Crossing major version boundary (${oldSv.major}.x -> ${newSv.major}.x); review release notes and run full project check.`,
        fixCommand: 'typelang check --no-cache',
        explain: {
          why: UPGRADE_ISSUE_DOCS.TLU007.why,
          details: `Major bumps from v${baseline} to v${targetVersion} may contain breaking syntax, type-system, or runtime changes.`,
          steps: UPGRADE_ISSUE_DOCS.TLU007.howToFix,
        },
      });
    }
  }

  // 7. TLU008: Dependencies vs lockfile check
  if (manifestResult && manifestResult.manifest.dependencies) {
    const depKeys = Object.keys(manifestResult.manifest.dependencies);
    if (depKeys.length > 0 && projectRoot) {
      const lockPath = path.join(projectRoot, LOCKFILE_FILENAME);
      if (!fs.existsSync(lockPath)) {
        issues.push({
          code: 'TLU008',
          severity: 'warning',
          title: `Missing ${LOCKFILE_FILENAME} for ${depKeys.length} dependency(s)`,
          summary: `Dependencies (${depKeys.join(', ')}) are declared in ${manifestResult.filename}, but no ${LOCKFILE_FILENAME} exists.`,
          file: LOCKFILE_FILENAME,
          fixCommand: 'typelang install',
          explain: {
            why: UPGRADE_ISSUE_DOCS.TLU008.why,
            details: `Without ${LOCKFILE_FILENAME}, git branches/tags can shift independently of your TypeLang compiler upgrade.`,
            steps: UPGRADE_ISSUE_DOCS.TLU008.howToFix,
          },
        });
      } else {
        try {
          const lock = parseLockfile(fs.readFileSync(lockPath, 'utf8'));
          const missingDeps: string[] = [];
          for (const depName of depKeys) {
            try {
              const spec = parseGitDependencySpec(manifestResult.manifest.dependencies[depName]);
              if (!lock.packages[spec.canonicalKey]) {
                missingDeps.push(depName);
              }
            } catch {
              missingDeps.push(depName);
            }
          }
          if (missingDeps.length > 0) {
            issues.push({
              code: 'TLU008',
              severity: 'warning',
              title: `${LOCKFILE_FILENAME} is out of sync with ${manifestResult.filename}`,
              summary: `Unlocked dependency(s): ${missingDeps.join(', ')}.`,
              file: LOCKFILE_FILENAME,
              fixCommand: 'typelang install',
              explain: {
                why: UPGRADE_ISSUE_DOCS.TLU008.why,
                details: `Entries missing from ${LOCKFILE_FILENAME}: ${missingDeps.join(', ')}.`,
                steps: UPGRADE_ISSUE_DOCS.TLU008.howToFix,
              },
            });
          }
        } catch (err: any) {
          issues.push({
            code: 'TLU008',
            severity: 'error',
            title: `Invalid ${LOCKFILE_FILENAME}`,
            summary: err?.message || String(err),
            file: LOCKFILE_FILENAME,
            fixCommand: 'typelang install',
            explain: {
              why: UPGRADE_ISSUE_DOCS.TLU008.why,
              details: `Failed parsing ${LOCKFILE_FILENAME}: ${err?.message || String(err)}`,
              steps: UPGRADE_ISSUE_DOCS.TLU008.howToFix,
            },
          });
        }
      }
    }
  }

  // 8. Compile & Typecheck project sources + inspect graphics/native imports
  let filesChecked = 0;
  let sourcesCompiled = false;
  let compileDiagnostics: Diagnostic[] = [];

  if (options.checkSources !== false && !manifestParseError && projectRoot) {
    try {
      const proj = compileCliProject(projectRoot, undefined, { useCache: false });
      sourcesCompiled = true;
      filesChecked = proj.records.length || 1;
      compileDiagnostics = proj.diagnostics;

      const errors = proj.diagnostics.filter(d => d.severity === 'error');
      const warnings = proj.diagnostics.filter(d => d.severity === 'warning');

      if (errors.length > 0 || warnings.length > 0) {
        const preview = [...errors, ...warnings].slice(0, 6);
        for (const diag of preview) {
          const relFile = diag.file
            ? (path.relative(cwd, diag.file) || path.basename(diag.file))
            : undefined;
          issues.push({
            code: 'TLU011',
            severity: diag.severity === 'error' ? 'error' : 'warning',
            title: `${diag.category || (diag.severity === 'error' ? 'Compile Error' : 'Warning')}${relFile ? ` in ${relFile}:${diag.line}` : ''}`,
            summary: diag.message,
            file: relFile,
            line: diag.line,
            col: diag.col,
            fixCommand: 'typelang check --no-cache',
            explain: {
              why: UPGRADE_ISSUE_DOCS.TLU011.why,
              details: explainDiagnosticCategory(diag),
              steps: [
                diag.hint || `Inspect ${relFile ? `${relFile}:${diag.line}:${diag.col}` : 'source'} cleanly.`,
                'Run `typelang check --no-cache` to see full underlined source spans.',
              ],
            },
          });
        }
        const remaining = errors.length + warnings.length - preview.length;
        if (remaining > 0) {
          issues.push({
            code: 'TLU011',
            severity: errors.length > 0 ? 'error' : 'warning',
            title: `Plus ${remaining} additional project diagnostic(s)`,
            summary: `Run \`typelang check --no-cache\` to inspect all ${errors.length} error(s) and ${warnings.length} warning(s).`,
            fixCommand: 'typelang check --no-cache',
            explain: {
              why: UPGRADE_ISSUE_DOCS.TLU011.why,
              details: `Total across ${filesChecked} file(s): ${errors.length} error(s), ${warnings.length} warning(s).`,
              steps: UPGRADE_ISSUE_DOCS.TLU011.howToFix,
            },
          });
        }
      }

      // Check if project imports native/graphics modules like Raylib or ImGui
      let usesGraphics = false;
      for (const rec of proj.records) {
        const src = host.readFile(rec.filePath) || '';
        if (/\bimport\s+(?:Raylib|ImGui)\b/.test(src)) {
          usesGraphics = true;
          break;
        }
      }
      if (!usesGraphics && fs.existsSync(proj.entryPath)) {
        const entrySrc = host.readFile(proj.entryPath) || '';
        if (/\bimport\s+(?:Raylib|ImGui)\b/.test(entrySrc)) {
          usesGraphics = true;
        }
      }

      if (usesGraphics) {
        const installRec = isVersionInstalled(targetVersion)
          ? readInstallRecord(path.join(getVersionsDir(), targetVersion))
          : null;
        const missingNative = installRec && !installRec.artifacts.includes('native');
        const remoteLacksNative =
          options.targetRelease && !options.targetRelease.assets.native;
        if (missingNative || remoteLacksNative) {
          issues.push({
            code: 'TLU009',
            severity: 'info',
            title: `Project uses Raylib/ImGui; target v${targetVersion} lacks cached native binary`,
            summary: remoteLacksNative
              ? `Release v${targetVersion} has no prebuilt native asset; building executables uses local clang + runtime sources.`
              : `Optional \`native\` artifact is not installed for v${targetVersion}.`,
            fixCommand: missingNative ? `typelang upgrade ${targetVersion} --native` : undefined,
            explain: {
              why: UPGRADE_ISSUE_DOCS.TLU009.why,
              details: 'Raylib and ImGui programs compile natively via `typelang build --target native` (requiring `clang` and optionally SDL2 for windowed GUI).',
              steps: UPGRADE_ISSUE_DOCS.TLU009.howToFix,
            },
          });
        }
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (/No input file|Could not locate entrypoint|File not found|manifest/i.test(msg)) {
        issues.push({
          code: 'TLU010',
          severity: 'warning',
          title: 'Could not locate project entrypoint for pre-flight check',
          summary: msg,
          fixCommand: manifestResult ? `Verify '${manifestResult.manifest.entry || 'src/main.tl'}' exists` : 'typelang init',
          explain: {
            why: UPGRADE_ISSUE_DOCS.TLU010.why,
            details: msg,
            steps: UPGRADE_ISSUE_DOCS.TLU010.howToFix,
          },
        });
      }
    }
  }

  const errorCount = issues.filter(i => i.severity === 'error').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;
  const infoCount = issues.filter(i => i.severity === 'info').length;

  return {
    inProject: true,
    projectRoot,
    manifestPath,
    dotfilePath,
    pin,
    activeCompilerVersion,
    currentProjectPin,
    targetVersion,
    filesChecked,
    sourcesCompiled,
    compileDiagnostics,
    issues,
    errorCount,
    warningCount,
    infoCount,
    releaseHighlights: extractReleaseHighlights(options.targetRelease?.notes),
  };
}

export interface ProjectPinUpdateResult {
  updatedFiles: Array<{ filePath: string; kind: 'dotfile' | 'manifest'; version: string }>;
  resolvedConflict: boolean;
  previousPin: string | null;
  version: string;
}

export function applyProjectTypeLangUpdate(
  cwd: string,
  targetVersion: string,
  mode: 'auto' | 'dotfile' | 'manifest' | 'sync' = 'auto'
): ProjectPinUpdateResult {
  const prevPin = resolveProjectPin(cwd);
  const previousVersion = prevPin.active?.version ?? null;
  const updatedFiles: Array<{ filePath: string; kind: 'dotfile' | 'manifest'; version: string }> = [];

  const host = new NodeSystemHost(fs, path);
  let manifestInfo: ManifestLoadResult | null = null;
  try {
    manifestInfo = findManifestInHost(host, cwd);
  } catch {
    manifestInfo = null;
  }

  const dotDir = manifestInfo?.rootDir || (prevPin.dotfile ? path.dirname(prevPin.dotfile.filePath) : path.resolve(cwd));
  const dotPath = prevPin.dotfile?.filePath || path.join(dotDir, TYPELANG_VERSION_FILENAME);
  const dotExists = fs.existsSync(dotPath);

  if (mode === 'dotfile') {
    const res = pinProjectVersion(dotDir, targetVersion, 'dotfile');
    updatedFiles.push(res);
  } else if (mode === 'manifest') {
    const res = pinProjectVersion(manifestInfo ? manifestInfo.rootDir : cwd, targetVersion, 'manifest');
    updatedFiles.push(res);
  } else if (mode === 'sync') {
    if (manifestInfo) {
      updatedFiles.push(pinProjectVersion(manifestInfo.rootDir, targetVersion, 'manifest'));
    }
    if (dotExists || !manifestInfo) {
      updatedFiles.push(pinProjectVersion(dotDir, targetVersion, 'dotfile'));
    }
  } else {
    // auto: update manifest if present (or dotfile if no manifest), AND keep existing dotfile synced so it won't shadow stale!
    const primary = pinProjectVersion(manifestInfo ? manifestInfo.rootDir : dotDir, targetVersion, 'auto');
    updatedFiles.push(primary);
    if (primary.kind === 'manifest' && dotExists) {
      const dotRes = pinProjectVersion(path.dirname(dotPath), targetVersion, 'dotfile');
      updatedFiles.push(dotRes);
    }
  }

  return {
    updatedFiles,
    resolvedConflict: Boolean(prevPin.conflict && updatedFiles.length > 0),
    previousPin: previousVersion,
    version: updatedFiles[0].version,
  };
}

export function renderCompatibilityReport(
  report: ProjectCompatibilityReport,
  options: { explain?: boolean; cwd: string; writeLine?: (line: string) => void }
): void {
  const log = options.writeLine ?? ((line: string) => console.log(line));
  const showExplain = Boolean(options.explain);

  if (!report.inProject) {
    log(chalk.dim('  No TypeLang project manifest or .typelang-version detected in current directory.'));
    return;
  }

  const rootLabel = path.relative(options.cwd, report.projectRoot || options.cwd) || '.';
  log(chalk.bold.hex('#38bdf8')(`\nProject Compatibility Check (${rootLabel})`));
  log(
    `  Compiler: ${chalk.bold(`v${report.activeCompilerVersion}`)}   ` +
    `Project Pin: ${report.currentProjectPin ? chalk.bold(`v${report.currentProjectPin}`) : chalk.dim('(unpinned)')}   ` +
    `Target: ${chalk.cyan.bold(`v${report.targetVersion}`)}`
  );
  if (report.sourcesCompiled) {
    log(chalk.dim(`  Checked ${report.filesChecked} source file(s)`));
  }

  if (report.releaseHighlights.length > 0) {
    log(chalk.bold('\n  Release Notes Highlights:'));
    for (const h of report.releaseHighlights) {
      log(chalk.dim(`    ${icons.bullet} ${h}`));
    }
  }

  if (report.issues.length === 0) {
    log(chalk.green(`\n${icons.success} No compatibility issues detected for v${report.targetVersion}.`));
    return;
  }

  log('');
  for (const issue of report.issues) {
    const icon =
      issue.severity === 'error'
        ? icons.error
        : issue.severity === 'warning'
        ? icons.warning
        : icons.info;
    const badge =
      issue.severity === 'error'
        ? chalk.red(`[${issue.code}]`)
        : issue.severity === 'warning'
        ? chalk.yellow(`[${issue.code}]`)
        : chalk.cyan(`[${issue.code}]`);

    log(`  ${icon} ${badge} ${chalk.bold(issue.title)}`);
    log(`      ${issue.summary}`);
    if (issue.fixCommand) {
      log(`      ${chalk.dim('Fix:')} ${chalk.cyan(issue.fixCommand)}`);
    }

    if (showExplain) {
      log(chalk.dim(`      Why:     ${issue.explain.why}`));
      if (issue.explain.details) {
        log(chalk.dim(`      Details: ${issue.explain.details}`));
      }
      if (issue.explain.steps.length > 0) {
        log(chalk.dim('      Steps:'));
        for (const step of issue.explain.steps) {
          log(chalk.dim(`        - ${step}`));
        }
      }
    }
  }

  if (!showExplain) {
    log(chalk.dim(`\n  Run with ${chalk.bold('--explain')} (or ${chalk.bold('--explain <CODE>')}) for detailed causes and remediation steps.`));
  }
}

export function renderExplainReference(
  entries: UpgradeIssueReferenceEntry[],
  writeLine: (line: string) => void = (l) => console.log(l)
): void {
  writeLine(chalk.bold.hex('#38bdf8')('\nTypeLang Upgrade & Project Diagnostic Reference\n'));
  for (const entry of entries) {
    const badge =
      entry.severity === 'error'
        ? chalk.red(`[${entry.code}]`)
        : entry.severity === 'warning'
        ? chalk.yellow(`[${entry.code}]`)
        : chalk.cyan(`[${entry.code}]`);
    writeLine(`  ${badge} ${chalk.bold(entry.title)}`);
    writeLine(`    ${chalk.dim('Why:')} ${entry.why}`);
    writeLine(`    ${chalk.dim('How to fix:')}`);
    for (const step of entry.howToFix) {
      writeLine(`      - ${step}`);
    }
    writeLine('');
  }
}
